# Desktop design (Phase 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the one-page desktop app into the approved window: chats sidebar, phone-style chat with agents, Settings pages, tray on close.

**Architecture:** Same Tauri app. Rust gains a tray, close-to-tray, an agent list and reply stats. The frontend (`src/index.html`, `styles.css`, `main.js`) is rewritten to the mock; agent faces are the phone's SVG files copied into `src/faces/`.

**Tech Stack:** Tauri 2 (`tray-icon` feature, `tauri-plugin-notification`), plain HTML/CSS/JS.

**Spec:** the approved mock `Obsidian Vault/Attachments/Monk brand/monk-desktop-mock.html` (video `monk-desktop-walkthrough.mp4`), Phase 4 of the vault note "Monk AI design roadmap", plus the owner's changes of 2026-12-19:
- you can chat and switch between agents;
- the logo on the empty chat page spins;
- the line under replies varies ("Sat with it for 4 s" is one of several);
- the Settings icon is a gear, not a sun.

## Global Constraints
- Graphite colours, the same values as the current `styles.css`. Dark mode follows the system.
- Closing the window hides it to the tray. The model keeps running. Quit lives in the tray menu, and quitting still stops llama-server (the existing `RunEvent::Exit` handler).
- Start with Windows opens hidden in the tray (`--tray`).
- Reduce Motion: no spin and no face motion (`prefers-reduced-motion`).
- No new behaviour beyond the mock: every existing setting keeps its command and its wording about risk.

## Review Focus
- A chat whose agent was deleted on the phone: show it as plain Monk AI. It must not crash.
- Send with no model running: the existing "Run a model first." shows as an inline error chip, and the user's text stays.
- Close to tray, then "Open Monk AI" from the tray: the window returns with the same chat.
- An agent with no `look` (made before Phase 3): use its legacy face, else a look from its id, as the phone does.
- Two quick sends: the second waits, as today with `chatBusy`.

---

### Task 1: Rust — tray, close-to-tray, agents, reply stats
**Files:** `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`, `src-tauri/src/chat.rs`, `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`

**Interfaces (produced):**
- `agent_list() -> [{id, name, face, look}]`: live `assistants` records, sorted by name.
- `chat_list() -> [{id, title, assistant_id}]`
- `chat_open(id) -> [{role, content, out_tokens, tps, secs}]`
- `chat_send(conversation_id: Option<String>, text, assistant_id: Option<String>) -> {id, tokens, tps, secs}`
  - `assistant_id` is used only when a new chat is made.
  - The assistant message stores `out_tokens`, `tps` and `secs`.
- `chat::stats(tokens: usize, first_ms: i64, end_ms: i64) -> f64` (tok/s), with a unit test.
- Event `away-changed` when the tray toggles away mode.

Steps:
- [ ] Test `chat::stats`: 48 tokens over 2000 ms gives 24.0; 0 ms gives 0.0.
- [ ] Test `agent_list` against `tests::shared`: a deleted assistant is left out.
- [ ] Implement the stats, the agent list and the chat changes.
- [ ] Add the tray: the C87 icon; the menu is Open Monk AI / Reach me away from home (check) / Stop model / Quit; a left click shows the window.
- [ ] On `CloseRequested`, prevent the close and hide the window. Show the "Monk AI is still running" notification once per run.
- [ ] Autostart passes `--tray`. When it is present, the window starts hidden.
- [ ] Window size 1180×780, minimum 820×560.
- [ ] Run `cargo test`; it passes. Commit.

### Task 2: Frontend rewrite
**Files:** `src/index.html`, `src/styles.css`, `src/main.js`, `src/faces/*.svg` (copied from the phone's `assets/faces/look`), `src/face.js`

- [ ] Layout from the mock: title-less window (the system title bar stays), sidebar, chat, status bar, and Settings with grouped nav and pages.
- [ ] Chat:
  - the user bubble;
  - the answer as a document (paragraphs, `#` headings, `-` lists, **bold**; text is escaped first);
  - the spinning C87 thinking line with rotating lines;
  - then the done line `<varied phrase> · N tok/s · N tokens`.
  - The phrase is picked by the message's index from a pool of 8, so the same reply always shows the same phrase.
- [ ] Agents:
  - the header chip opens a picker (Monk AI plus each agent, with its face);
  - picking one starts a new chat with that agent;
  - agent chats show the face in the sidebar, the header and beside replies;
  - the empty page shows the agent's face and "{Name} is ready.";
  - plain Monk AI shows the C87 mark, spinning.
- [ ] Settings pages, wired to the existing commands: Model, Start and close, Pair your phone, Away from home, Obsidian vault, Commands, Your data. Delete asks in an in-app dialog.
- [ ] The gear icon is a real gear.
- [ ] Run the app (`npx tauri dev`), click through every screen, and take screenshots. Commit.
