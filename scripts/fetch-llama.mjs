// Downloads the pinned llama.cpp build for one computer into src-tauri/llama (bundled with the app) and checks its SHA-256.
// Run: node scripts/fetch-llama.mjs <win-arm64|win-x64|mac-arm64|mac-x64|linux-x64>
// The default guesses this computer, but x64 Node on a Windows ARM PC reports x64: pass the target there.
// Windows and Linux x64 use the Vulkan build: it uses an NVIDIA, AMD or Intel graphics card and falls back to the
// processor without one. Mac builds use Metal. Windows ARM stays on the processor build.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TAG = 'b13171';
const BUILDS = {
  'win-arm64': { file: `llama-${TAG}-bin-win-cpu-arm64.zip`, sha256: 'ce9979d10ef19cda45ffcec16fe32ccb390ab25b3316ddf2ccf4246cbbd12c98' },
  'win-x64': { file: `llama-${TAG}-bin-win-vulkan-x64.zip`, sha256: '71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd' },
  'mac-arm64': { file: `llama-${TAG}-bin-macos-arm64.tar.gz`, sha256: '2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b' },
  'mac-x64': { file: `llama-${TAG}-bin-macos-x64.tar.gz`, sha256: 'bae9cd399cb4d676a85c736edbc7c0ef4e186a5be615efd0b8d17bdaaff04b86' },
  'linux-x64': { file: `llama-${TAG}-bin-ubuntu-vulkan-x64.tar.gz`, sha256: '40233e459624654c2d05cc4e43df51c3072be4ac255e3d83e69380fe1a2708b0' },
};
const os = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform];
const target = process.argv[2] ?? `${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
const b = BUILDS[target];
if (!b) throw new Error(`unknown target ${target}; one of ${Object.keys(BUILDS).join(', ')}`);

const res = await fetch(`https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/${b.file}`);
if (!res.ok) throw new Error(`download failed ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
const got = createHash('sha256').update(buf).digest('hex');
if (got !== b.sha256) throw new Error(`SHA-256 mismatch: ${got}`);

const out = join(import.meta.dirname, '..', 'src-tauri', 'llama');
const tmp = `${out}.tmp`;
rmSync(out, { recursive: true, force: true });
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const archive = join(tmp, b.file);
writeFileSync(archive, buf);
// Windows' own bsdtar reads zip files; a Git Bash tar on PATH cannot.
execFileSync(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar', ['-xf', archive, '-C', tmp]);
rmSync(archive);
// The Mac and Linux archives hold one folder (llama-<tag>/); the Windows ones are flat.
const top = readdirSync(tmp);
const from = top.length === 1 && statSync(join(tmp, top[0])).isDirectory() ? join(tmp, top[0]) : tmp;
// Each file is copied on its own, following links: library version symlinks (libllama-common.1.dylib) become
// plain files, which every installer format carries. cpSync's dereference dropped them on a Mac (2026-12-12).
mkdirSync(out, { recursive: true });
for (const f of readdirSync(from)) if (statSync(join(from, f)).isFile()) copyFileSync(join(from, f), join(out, f));
rmSync(tmp, { recursive: true, force: true });
// Only the server and its libraries ship with the app; the other llama tools are not needed.
// Programs are .exe files or files with no extension; libraries (.dll, .so, .dylib, such as llama-common.dll) all stay.
const tool = (f) => (f.endsWith('.exe') || (/^(llama|ggml)/.test(f) && !f.includes('.'))) && !/^llama-server(\.exe)?$/.test(f);
for (const f of readdirSync(out)) if (tool(f)) rmSync(join(out, f));
console.log(`llama.cpp ${TAG} ${target} ready in ${out}`);
