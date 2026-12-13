# Monk AI for your computer

Runs a bigger AI model on your computer so the Monk AI phone app can use it. Everything stays on your own devices: the phone and the computer talk over your Wi-Fi, encrypted end to end with a key that only your phone and computer share (from the pairing QR code).

## Download

Get the installer for your computer from [Releases](../../releases/latest):

- **Windows (most PCs, Intel or AMD):** `Monk AI_x.y.z_x64-setup.exe`
- **Windows on ARM (Snapdragon):** `Monk AI_x.y.z_arm64-setup.exe`
- **Mac (Apple Silicon or Intel):** the `.dmg` for your Mac
- **Linux:** the `.AppImage` or `.deb`

Then open Monk AI, download a model, tap Run, and scan the pairing code from the phone app (Settings > Your computer). Tick "Start Monk AI when this computer starts" to keep it ready.

**Your data here (v0.2.0):** a paired phone keeps its chats, memories, notes, reminders and agents in step with this computer, sealed with a key kept in the computer's secure key store. That copy is also a backup: a new phone that pairs gets everything back. The Chat section talks to the model with your memories and agents, and its chats show up on the phone. Delete synced data removes the copy (a paired phone puts it back at its next sync).

**"Windows protected your PC"?** Click **More info**, then **Run anyway**. The installers are not signed yet. On a Mac, right-click the app and choose **Open**.

## Build it yourself

Needs Node 22 and Rust.

```
npm ci
node scripts/fetch-llama.mjs <win-x64|win-arm64|mac-arm64|mac-x64|linux-x64>
npx tauri build
```

The model runs in [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, downloaded and checked by `scripts/fetch-llama.mjs`.

## Security

Found a security problem? Please report it privately through GitHub's "Report a vulnerability" on this repo, not in a public issue.

Copyright © 2026 Monk AI. All rights reserved. The source is public so anyone can check what runs on their computer; it is not licensed for reuse.
