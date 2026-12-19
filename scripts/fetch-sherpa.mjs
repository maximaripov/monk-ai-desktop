// Downloads the pinned sherpa-onnx build for one computer into src-tauri/sherpa (bundled with the app) and checks its SHA-256.
// Only the speech-to-text and voice programs ship, with ONNX Runtime; the speech and voice models download on first use.
// Run: node scripts/fetch-sherpa.mjs <win-arm64|win-x64|mac-arm64|mac-x64|linux-x64> (same targets as fetch-llama.mjs)
// Windows uses the MT builds: the C++ runtime is inside, so no Visual C++ redistributable is needed.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TAG = 'v2.0.4';
const BUILDS = {
  'win-arm64': { name: 'win-arm64-shared-MT-Release', sha256: '3d47e4be9a235fbee895c3e0ab066480bcca29cde768acd9609645ddf51259a1' },
  'win-x64': { name: 'win-x64-shared-MT-Release', sha256: '111d4a471e049b65137bef589837f4fdcab4d4732cc4e4a7f2412f16063d41bc' },
  'mac-arm64': { name: 'osx-arm64-shared', sha256: 'c90764fa60b1a9df34e67e2770a41d1f55e7e412c0f8a38cf43415b5ab8e028e' },
  'mac-x64': { name: 'osx-x64-shared', sha256: 'c4b5c47486516affccd26200e14dd0c4553fee1e8239bce901dac4e9948d7bf5' },
  'linux-x64': { name: 'linux-x64-shared', sha256: '941e4d2617bd6cc7a57c0b5db13d1066cecaf1972c500e885bbfd754d441f4d0' },
};
const os = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform];
const target = process.argv[2] ?? `${os}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
const b = BUILDS[target];
if (!b) throw new Error(`unknown target ${target}; one of ${Object.keys(BUILDS).join(', ')}`);

const file = `sherpa-onnx-${TAG}-${b.name}.tar.bz2`;
const res = await fetch(`https://github.com/k2-fsa/sherpa-onnx/releases/download/${TAG}/${file}`);
if (!res.ok) throw new Error(`download failed ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
const got = createHash('sha256').update(buf).digest('hex');
if (got !== b.sha256) throw new Error(`SHA-256 mismatch: ${got}`);

const out = join(import.meta.dirname, '..', 'src-tauri', 'sherpa');
const tmp = `${out}.tmp`;
rmSync(out, { recursive: true, force: true });
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const archive = join(tmp, file);
writeFileSync(archive, buf);
execFileSync(process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar', ['-xjf', archive, '-C', tmp]);
const from = join(tmp, `sherpa-onnx-${TAG}-${b.name}`);
// bin/ and lib/ keep their places: the Mac and Linux programs find their libraries in ../lib. On Windows bin/ has the
// DLLs the programs need; lib/ there only holds the C API for other programs, so it stays out.
const PROGRAMS = /^sherpa-onnx-offline(-tts)?(\.exe)?$/;
const LIBRARY = /\.(dll|so|dylib)(\.\d+)*$/;
for (const dir of target.startsWith('win') ? ['bin'] : ['bin', 'lib']) {
  mkdirSync(join(out, dir), { recursive: true });
  for (const f of readdirSync(join(from, dir))) {
    const p = join(from, dir, f);
    // Each file on its own, following links, as in fetch-llama.mjs.
    if (statSync(p).isFile() && (PROGRAMS.test(f) || LIBRARY.test(f))) copyFileSync(p, join(out, dir, f));
  }
}
// Their licences travel with them. v2.0.4 builds no espeak-ng (checked in its CMake files, 2026-12-19).
writeFileSync(
  join(out, 'NOTICE.txt'),
  `sherpa-onnx ${TAG} (Apache License 2.0), https://github.com/k2-fsa/sherpa-onnx/tree/${TAG}\n` +
    'ONNX Runtime (MIT License), https://github.com/microsoft/onnxruntime\n' +
    'Full licence texts: https://www.apache.org/licenses/LICENSE-2.0 and https://opensource.org/license/mit\n',
);
rmSync(tmp, { recursive: true, force: true });
console.log(`sherpa-onnx ${TAG} ${target} ready in ${out}`);
