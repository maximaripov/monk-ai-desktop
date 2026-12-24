// Monk AI for your computer (Plan 7a): runs a bigger model with llama.cpp and lets the paired phone use it
// over the local network, end-to-end encrypted with a key shared by QR code.
mod crypto;
mod extra;
mod hf;
mod keys;
mod link;
mod llama;
mod store;
mod imported;
mod catalog;
mod chat;
mod tasks;
mod web;
mod attach;
mod voice;
mod relay;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64URL};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;

pub struct St {
    pub server: Option<llama::Server>,
    pub model_name: Option<String>,
    pub loading: bool,
}

pub struct Shared {
    pub key: Mutex<crypto::Key>,
    pub replay: link::ReplayLock,
    pub state: Mutex<St>,
    pub link_error: Mutex<Option<String>>,
    // Plan 7b: the synced copy of the phone's data. std Mutex: rusqlite calls are blocking and short.
    pub store: std::sync::Mutex<store::Store>,
    // Where the keys live; File means the OS secure store could not be used.
    pub key_source: keys::KeySource,
    vault: keys::OsVault,
    // Away mode (relay.rs): what the relay connection is doing, and a nudge to reconnect with new settings or key.
    pub relay_state: Mutex<String>,
    pub relay_kick: tokio::sync::Notify,
    data_dir: PathBuf,
    resource_dir: PathBuf,
}

// Bigger models than the phone can hold, pinned to exact files (same sources as the phone catalog).

// Image projectors are saved as <id>.mmproj.gguf next to the model; llama::start loads one when it is there.

fn models_dir(s: &Shared) -> PathBuf {
    s.data_dir.join("models")
}

fn pair_code(ip: &str, key: &crypto::Key) -> String {
    format!("monk1|{ip}|{}|{}", link::port(), B64URL.encode(key))
}

fn qr_svg(text: &str) -> String {
    qrcode::QrCode::new(text.as_bytes())
        .map(|c| c.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).quiet_zone(true).build())
        .unwrap_or_default()
}

#[tauri::command]
async fn status(shared: tauri::State<'_, Arc<Shared>>) -> Result<Value, String> {
    let ip = local_ip_address::local_ip().map(|i| i.to_string()).unwrap_or_else(|_| "unknown".into());
    let code = pair_code(&ip, &*shared.key.lock().await);
    let st = shared.state.lock().await;
    let dir = models_dir(&shared);
    let models: Vec<Value> = catalog::load(&shared.data_dir)
        .into_iter()
        .filter_map(|m| {
            let downloaded = dir.join(format!("{}.gguf", m.id)).exists();
            if m.retired && !downloaded {
                return None;
            }
            let mut v = serde_json::to_value(&m).ok()?;
            v["downloaded"] = json!(downloaded);
            v["sees"] = json!(m.mmproj.is_some());
            Some(v)
        })
        .collect();
    Ok(json!({
        "model": st.model_name,
        "running": st.server.is_some(),
        "loading": st.loading,
        "ip": ip,
        "port": link::port(),
        "code": code,
        "qr": qr_svg(&code),
        "linkError": *shared.link_error.lock().await,
        "keyFile": shared.key_source == keys::KeySource::File,
        "plus": shared.data_dir.join(PLUS_FILE).exists(),
        "imported": imported::load(&shared.data_dir).iter().map(|i| json!({ "name": i.name, "path": i.path, "exists": std::path::Path::new(&i.path).exists(), "about": i.about })).collect::<Vec<_>>(),
        "models": models,
    }))
}

#[tauri::command]
async fn start_model(shared: tauri::State<'_, Arc<Shared>>, path: String, name: String, context: Option<u32>) -> Result<(), String> {
    {
        let mut st = shared.state.lock().await;
        if st.loading {
            return Err("A model is already loading.".into());
        }
        st.loading = true;
        // Only one model at a time: the old one stops first.
        st.server = None;
        st.model_name = None;
    }
    let r = llama::start(&llama::binary_in(&shared.resource_dir), &PathBuf::from(&path), llama::context_or_default(context)).await;
    let mut st = shared.state.lock().await;
    st.loading = false;
    let server = r?;
    st.server = Some(server);
    st.model_name = Some(name);
    Ok(())
}

#[tauri::command]
fn import_model(shared: tauri::State<'_, Arc<Shared>>, path: String) -> Result<Value, String> {
    let i = imported::add(&shared.data_dir, std::path::Path::new(&path))?;
    Ok(json!({ "name": i.name, "path": i.path }))
}

#[tauri::command]
fn remove_import(shared: tauri::State<'_, Arc<Shared>>, path: String) -> Result<(), String> {
    imported::remove(&shared.data_dir, &path)
}

#[tauri::command]
async fn stop_model(shared: tauri::State<'_, Arc<Shared>>) -> Result<(), String> {
    let mut st = shared.state.lock().await;
    st.server = None;
    st.model_name = None;
    Ok(())
}

#[tauri::command]
async fn model_path(shared: tauri::State<'_, Arc<Shared>>, id: String) -> Result<String, String> {
    catalog::find(&shared.data_dir, &id).ok_or("unknown model")?;
    Ok(models_dir(&shared).join(format!("{id}.gguf")).to_string_lossy().into_owned())
}

#[tauri::command]
async fn download(app: tauri::AppHandle, shared: tauri::State<'_, Arc<Shared>>, id: String) -> Result<String, String> {
    let m = catalog::find(&shared.data_dir, &id).ok_or("unknown model")?;
    let dir = models_dir(&shared);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    // The projector first: once <id>.gguf is there, the model counts as downloaded and must be able to see.
    let all = m.file_bytes + m.mmproj.as_ref().map_or(0, |p| p.file_bytes);
    let mut base = 0;
    if let Some(p) = &m.mmproj {
        fetch_exact(&app, &id, &p.url, &dir.join(format!("{id}.mmproj.gguf")), base, all, p.file_bytes).await?;
        base = p.file_bytes;
    }
    let done = dir.join(format!("{id}.gguf"));
    fetch_exact(&app, &id, &m.url, &done, base, all, m.file_bytes).await?;
    Ok(done.to_string_lossy().into_owned())
}

#[tauri::command]
async fn hf_search(words: String) -> Result<Vec<catalog::Model>, String> {
    hf::search(&words).await
}

#[tauri::command]
fn hf_remember(shared: tauri::State<'_, Arc<Shared>>, model: catalog::Model) -> Result<(), String> {
    catalog::remember(&shared.data_dir, model)
}

// The newest list of models; true when it changed.
#[tauri::command]
async fn models_refresh(shared: tauri::State<'_, Arc<Shared>>) -> Result<bool, String> {
    Ok(catalog::refresh(&shared.data_dir).await)
}

// The exact size, as on the phone: a cut-off file is thrown away, never used.
async fn fetch_exact(app: &tauri::AppHandle, id: &str, url: &str, done: &std::path::Path, base: u64, all: u64, bytes: u64) -> Result<(), String> {
    if done.exists() {
        return Ok(());
    }
    fetch(app, id, url, done, base, all).await?;
    if std::fs::metadata(done).map(|x| x.len()).unwrap_or(0) != bytes {
        let _ = std::fs::remove_file(done);
        return Err("The download was incomplete. Try again.".into());
    }
    Ok(())
}

// base and all: progress across several files of one download (0 and 0 for a single file).
async fn fetch(app: &tauri::AppHandle, id: &str, url: &str, done: &std::path::Path, base: u64, all: u64) -> Result<(), String> {
    if done.exists() {
        return Ok(());
    }
    let part = done.with_file_name(format!("{}.part", done.file_name().and_then(|n| n.to_str()).unwrap_or("download")));
    let res = reqwest::get(url).await.map_err(|_| "Download failed. Check your connection.")?;
    if !res.status().is_success() {
        return Err(format!("Download failed ({}).", res.status().as_u16()));
    }
    let total = if all > 0 { all } else { res.content_length().unwrap_or(0) };
    let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
    let mut got: u64 = base;
    let mut last = base;
    let mut stream = res.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "Download stopped. Try again.")?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        got += chunk.len() as u64;
        if got - last > 8_000_000 || got == total {
            last = got;
            let _ = app.emit("download", json!({ "id": id, "got": got, "total": total }));
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&part, done).await.map_err(|e| e.to_string())
}

// ---------- dictate and talk ----------
#[tauri::command]
fn voice_state(shared: tauri::State<'_, Arc<Shared>>) -> Value {
    let on = |k: &str| voice::ready(&shared.data_dir, k);
    // speech: some model that can hear is here. have: each one, for the Model page.
    let have: Vec<&str> = ["speech", "speech-tiny", "speech-small", "speech-turbo", "voice"].into_iter().filter(|k| on(k)).collect();
    json!({ "speech": voice::speech_kind(&shared.data_dir, "speech").is_some(), "voice": on("voice"), "have": have })
}

// kind: speech (Whisper base, about 160 MB) or voice (Supertonic 3, about 145 MB). Progress comes as "download" events.
#[tauri::command]
async fn voice_get(app: tauri::AppHandle, shared: tauri::State<'_, Arc<Shared>>, kind: String) -> Result<(), String> {
    let files = voice::files(&kind);
    if files.is_empty() {
        return Err("unknown speech model".into());
    }
    let d = voice::dir(&shared.data_dir, &kind);
    tokio::fs::create_dir_all(&d).await.map_err(|e| e.to_string())?;
    let all: u64 = files.iter().map(|m| m.bytes).sum();
    let mut base = 0;
    for m in files {
        let p = d.join(m.name);
        if std::fs::metadata(&p).map(|x| x.len() != m.bytes).unwrap_or(false) {
            let _ = std::fs::remove_file(&p);
        }
        fetch(&app, &format!("voice-{kind}"), m.url, &p, base, all).await?;
        // The exact size, as on the phone: a cut-off file is thrown away, never used.
        if std::fs::metadata(&p).map(|x| x.len()).unwrap_or(0) != m.bytes {
            let _ = std::fs::remove_file(&p);
            return Err("The download was incomplete. Try again.".into());
        }
        base += m.bytes;
    }
    Ok(())
}

// What was said: the window sends a 16 kHz mono WAV as the raw body and the language in the x-lang header.
#[tauri::command]
async fn transcribe(shared: tauri::State<'_, Arc<Shared>>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(wav) = request.body() else { return Err("No recording.".into()) };
    let lang = voice::language(request.headers().get("x-lang").and_then(|v| v.to_str().ok()).unwrap_or("en"));
    let picked = request.headers().get("x-speech").and_then(|v| v.to_str().ok()).unwrap_or("speech");
    let kind = voice::speech_kind(&shared.data_dir, picked).ok_or("Download the speech model first.")?;
    let model = voice::dir(&shared.data_dir, kind);
    let n = SAID.fetch_add(1, Ordering::SeqCst);
    let file = voice::dir(&shared.data_dir, &format!("heard-{n}")).with_extension("wav");
    tokio::fs::write(&file, wav).await.map_err(|e| e.to_string())?;
    let out = voice::run(&voice::program(&shared.resource_dir, "sherpa-onnx-offline"), &voice::speech_args(&model, kind, &file, &lang)).await;
    let _ = tokio::fs::remove_file(&file).await;
    Ok(voice::heard(&out?))
}

static SAID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

// One sentence in Monk's voice, as WAV bytes. Several may be made at once while one plays, so each gets its own file.
#[tauri::command]
async fn speak(shared: tauri::State<'_, Arc<Shared>>, text: String, sid: Option<u32>) -> Result<tauri::ipc::Response, String> {
    if !voice::ready(&shared.data_dir, "voice") {
        return Err("Download Monk's voice first.".into());
    }
    let text: String = text.chars().take(600).collect();
    let n = SAID.fetch_add(1, Ordering::SeqCst);
    let file = voice::dir(&shared.data_dir, &format!("said-{n}")).with_extension("wav");
    let r = voice::run(&voice::program(&shared.resource_dir, "sherpa-onnx-offline-tts"), &voice::voice_args(&voice::dir(&shared.data_dir, "voice"), &file, &text, sid.unwrap_or(voice::MONK_SID))).await;
    let bytes = tokio::fs::read(&file).await;
    let _ = tokio::fs::remove_file(&file).await;
    r?;
    Ok(tauri::ipc::Response::new(bytes.map_err(|_| "Monk's voice could not speak this.".to_string())?))
}

#[tauri::command]
async fn new_pairing(shared: tauri::State<'_, Arc<Shared>>) -> Result<(), String> {
    // A new pairing key; the synced copy stays (it is sealed with the storage key).
    let k = keys::new_key();
    keys::save(&shared.vault, "pairing", &shared.data_dir, &k);
    // The relay reconnects even if the Monk+ flag could not be removed.
    let cleared = swap_key(&shared, k).await;
    shared.relay_kick.notify_one();
    cleared
}

// Monk+ (bought on the phone): a flag file while the paired phone says it has it. A status badge only, locks nothing.
pub(crate) const PLUS_FILE: &str = "plus.on";

// New key and forgetting Monk+ both under the key lock, so the unpaired phone cannot set it again.
pub(crate) async fn swap_key(shared: &Shared, k: crypto::Key) -> Result<(), String> {
    let mut key = shared.key.lock().await;
    *key = k;
    flag(shared.data_dir.join(PLUS_FILE), false)
}

// Plan 7b: the chat window. Chats made here are records too, so they sync to the phone.
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn messages_of(st: &store::Store, conversation_id: &str) -> Vec<store::Record> {
    let mut m: Vec<_> = st.list("messages").into_iter().filter(|r| r.data["conversation_id"].as_str() == Some(conversation_id)).collect();
    m.sort_by_key(|r| r.data["created_at"].as_i64().unwrap_or(0));
    m
}

#[tauri::command]
fn chat_list(shared: tauri::State<'_, Arc<Shared>>) -> Vec<Value> {
    let Ok(st) = shared.store.lock() else { return vec![] };
    let mut c = st.list("conversations");
    c.sort_by_key(|r| std::cmp::Reverse(r.updated_at));
    c.iter().map(|r| json!({ "id": r.id, "title": r.data["title"].as_str().unwrap_or("Chat"), "assistant_id": r.data["assistant_id"], "updated_at": r.updated_at })).collect()
}

#[tauri::command]
fn chat_open(shared: tauri::State<'_, Arc<Shared>>, id: String) -> Vec<Value> {
    let Ok(st) = shared.store.lock() else { return vec![] };
    messages_of(&st, &id).iter().map(|r| json!({ "role": r.data["role"], "content": r.data["content"], "out_tokens": r.data["out_tokens"], "tps": r.data["tps"], "secs": r.data["secs"], "lookup": r.data["lookup"], "files": r.data["files"] })).collect()
}

// Rename or delete a chat from the chat list; the change syncs to the phone like any other (owner, 2026-12-19).
#[tauri::command]
fn chat_rename(shared: tauri::State<'_, Arc<Shared>>, id: String, title: String) -> Result<(), String> {
    let title: String = title.trim().chars().take(80).collect();
    if title.is_empty() {
        return Ok(());
    }
    let mut r = shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?.get("conversations", &id).ok_or("That chat is gone.")?;
    r.data["title"] = json!(title);
    r.updated_at = now_ms().max(r.updated_at + 1);
    put(&shared, r)
}

// Same as the phone's delete: the chat and its messages are marked deleted and their text wiped.
#[tauri::command]
fn chat_delete(shared: tauri::State<'_, Arc<Shared>>, id: String) -> Result<(), String> {
    let mut st = shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?;
    let now = now_ms();
    let mut recs: Vec<store::Record> = messages_of(&st, &id)
        .into_iter()
        .map(|mut m| {
            m.data["content"] = json!("");
            m.data["files"] = Value::Null;
            m.deleted = 1;
            m.updated_at = now.max(m.updated_at + 1);
            m
        })
        .collect();
    if let Some(mut c) = st.get("conversations", &id) {
        c.data["title"] = Value::Null;
        c.deleted = 1;
        c.updated_at = now.max(c.updated_at + 1);
        recs.push(c);
    }
    st.push(&recs).map(|_| ()).map_err(|e| e.to_string())
}

// The phone's agents, synced here, so a chat on the computer can be with one of them.
fn agents_of(shared: &Shared) -> Vec<Value> {
    let Ok(st) = shared.store.lock() else { return vec![] };
    let mut a = st.list("assistants");
    a.sort_by_key(|r| r.data["name"].as_str().unwrap_or("").to_lowercase());
    a.iter().map(|r| json!({ "id": r.id, "name": r.data["name"], "face": r.data["face"], "look": r.data["look"] })).collect()
}

#[tauri::command]
fn agent_list(shared: tauri::State<'_, Arc<Shared>>) -> Vec<Value> {
    agents_of(&shared)
}

// The phone's memories, synced here, for the Memory tab (d3, owner 2026-12-20). Newest first.
#[tauri::command]
fn memory_list(shared: tauri::State<'_, Arc<Shared>>) -> Vec<Value> {
    let Ok(st) = shared.store.lock() else { return vec![] };
    let mut m = st.list("memories");
    m.sort_by_key(|r| std::cmp::Reverse(r.data["created_at"].as_i64().unwrap_or(r.updated_at)));
    m.iter().map(|r| json!({ "id": r.id, "fact": r.data["fact"], "category": r.data["category"], "created_at": r.data["created_at"], "assistant_id": r.data["assistant_id"] })).collect()
}

// Same as the phone's forget: marked deleted with its text wiped, and the change syncs back.
#[tauri::command]
fn memory_delete(shared: tauri::State<'_, Arc<Shared>>, id: String) -> Result<(), String> {
    let mut r = shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?.get("memories", &id).ok_or("That memory is gone.")?;
    r.data["fact"] = json!("");
    r.deleted = 1;
    r.updated_at = now_ms().max(r.updated_at + 1);
    put(&shared, r)
}

fn put(shared: &Shared, r: store::Record) -> Result<(), String> {
    shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?.push(&[r]).map(|_| ()).map_err(|e| e.to_string())
}

fn message(shared: &Shared, conversation_id: &str, role: &str, content: &str) -> Result<store::Record, String> {
    let at = {
        let st = shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?;
        chat::next_created_at(now_ms(), &messages_of(&st, conversation_id))
    };
    Ok(
    store::Record {
        table: "messages".into(),
        id: chat::new_id(at),
        updated_at: at,
        deleted: 0,
        data: json!({ "conversation_id": conversation_id, "role": role, "content": content, "created_at": at }),
    })
}

// A whole (not streamed) answer from the running model, for short passes such as the search words. Empty on failure.
async fn complete(port: u16, api_key: &str, body: Value) -> String {
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Value>(64);
    tauri::async_runtime::spawn(link::chat(port, api_key.to_string(), body, tx));
    let mut out = String::new();
    while let Some(l) = rx.recv().await {
        if l["done"] == true {
            out = l["content"].as_str().unwrap_or("").to_string();
        }
    }
    out
}

// Web search settings: the service's id in web.json next to the data, the key in the system's secure store (never synced).
fn web_conf(shared: &Shared) -> Option<(String, String)> {
    let id = std::fs::read_to_string(shared.data_dir.join("web.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())?["provider"].as_str()?.to_string();
    let key = String::from_utf8(keys::Vault::get(&shared.vault, "web-search").ok()??).ok()?;
    Some((id, key))
}

// A PDF's text, read here: the window sends the file's bytes as the raw body.
#[tauri::command]
fn pdf_text(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err(attach::NO_TEXT.into()) };
    attach::pdf_text(bytes).map(|t| t.chars().take(attach::STORE_CHARS_MAX).collect()).map_err(String::from)
}

#[tauri::command]
fn web_get(shared: tauri::State<'_, Arc<Shared>>) -> Value {
    let conf = web_conf(&shared);
    json!({
        "provider": conf.as_ref().map(|c| c.0.clone()),
        "providers": web::PROVIDERS.iter().map(|p| json!({ "id": p.id, "name": p.name, "keyPage": p.key_page })).collect::<Vec<_>>(),
    })
}

#[tauri::command]
fn web_set(shared: tauri::State<'_, Arc<Shared>>, provider: String, key: String) -> Result<(), String> {
    web::provider(&provider).ok_or("Unknown search service.")?;
    let key = key.trim();
    if key.is_empty() {
        return Err("Paste your key first.".into());
    }
    if !keys::Vault::set(&shared.vault, "web-search", key.as_bytes()) {
        return Err("This computer would not save the key.".into());
    }
    std::fs::write(shared.data_dir.join("web.json"), json!({ "provider": provider }).to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
fn web_clear(shared: tauri::State<'_, Arc<Shared>>) {
    let _ = std::fs::remove_file(shared.data_dir.join("web.json"));
    keys::Vault::set(&shared.vault, "web-search", b"");
}

// Set by the Stop button; chat_send clears it when a reply starts.
static STOP: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn chat_stop() {
    STOP.store(true, Ordering::SeqCst);
}

#[tauri::command]
async fn chat_send(app: tauri::AppHandle, shared: tauri::State<'_, Arc<Shared>>, conversation_id: Option<String>, text: String, assistant_id: Option<String>, think: Option<bool>, web: Option<bool>, today: Option<String>, files: Option<Vec<Value>>, talk: Option<bool>, tuning: Option<Value>) -> Result<Value, String> {
    let sent_ms = now_ms();
    STOP.store(false, Ordering::SeqCst);
    let (port, api_key, model, can_see) = {
        let st = shared.state.lock().await;
        let s = st.server.as_ref().ok_or("Run a model first.")?;
        (s.port, s.api_key.clone(), st.model_name.clone().unwrap_or_else(|| "a local model".into()), s.can_see)
    };
    // Files come read by the window (text, a PDF's text, a photo as a JPEG data URL); only well-formed ones are kept.
    let files: Vec<Value> = files
        .unwrap_or_default()
        .into_iter()
        .filter(|a| a["name"].is_string() && match a["kind"].as_str() {
            Some("document") => a["data"].as_str().is_some_and(|d| !d.is_empty()),
            Some("image") => a["data"].as_str().is_some_and(|d| d.starts_with("data:image/jpeg;base64,")),
            _ => false,
        })
        .map(|a| json!({ "kind": a["kind"], "name": a["name"], "data": a["data"].as_str().unwrap().chars().take(attach::STORE_CHARS_MAX).collect::<String>() }))
        .take(attach::MAX_ATTACHMENTS)
        .collect();
    if !can_see && files.iter().any(|a| a["kind"] == "image") {
        return Err(attach::NO_SIGHT.into());
    }
    let id = match conversation_id {
        Some(id) => id,
        None => {
            let at = now_ms();
            let id = chat::new_id(at);
            put(&shared, store::Record { table: "conversations".into(), id: id.clone(), updated_at: at, deleted: 0, data: json!({ "title": chat::title_from(&text), "created_at": at, "assistant_id": assistant_id }) })?;
            id
        }
    };
    let mut said = message(&shared, &id, "user", &text)?;
    if !files.is_empty() {
        attach::save(&shared.data_dir, &said.id, &files).map_err(|e| e.to_string())?;
        // Names only, so the phone can show what was sent; the files themselves stay here.
        said.data["files"] = json!(files.iter().map(|a| json!({ "kind": a["kind"], "name": a["name"] })).collect::<Vec<_>>());
    }
    put(&shared, said)?;
    let mut prompt = {
        let st = shared.store.lock().map_err(|_| "The synced data is not available.")?;
        let agent = st.get("conversations", &id).and_then(|c| c.data["assistant_id"].as_str().and_then(|a| st.get("assistants", a)));
        let history = messages_of(&st, &id);
        let mut p = chat::build_prompt(&st.list("memories"), agent.as_ref(), &history, &model);
        attach::with_files(&mut p, &history, &|m| attach::load(&shared.data_dir, m), can_see);
        p
    };
    // Web (the globe): the app searches by itself for questions, as on the phone. A missing key or a failed search is the reply.
    let web_on = web.unwrap_or(false);
    let mut lookup: Option<String> = None;
    let mut fixed: Option<String> = None;
    let mut note = web::note(web_on).to_string();
    let talk = talk.unwrap_or(false);
    if web_on && web::wants_web(&text) {
        match web_conf(&shared) {
            None => fixed = Some("Web search is not connected. Add a key in Settings > Web search.".into()),
            Some((pid, key)) => {
                let earlier = prompt.iter().filter(|m| m["role"] == "user").rev().nth(1).and_then(|m| m["content"].as_str()).map(str::to_string);
                let today = today.unwrap_or_default();
                let raw = complete(port, &api_key, json!({ "messages": web::query_messages(&text, earlier.as_deref(), &today), "response_format": web::query_schema(), "n_predict": 60, "temperature": 0 })).await;
                let query = web::parse_query(&raw, &text);
                let name = web::provider(&pid).map(|p| p.name).unwrap_or("web");
                let _ = app.emit("chat-lookup", json!({ "id": id, "label": format!("Searching the web ({name}): \"{query}\"…") }));
                match web::search(&pid, &key, &query).await {
                    Err(e) => fixed = Some(e),
                    Ok(found) => {
                        let hosts = web::hosts_of(&found);
                        let label = format!("Searched the web ({name}): \"{query}\"{}", if hosts.is_empty() { String::new() } else { format!(" · {}", hosts.join(", ")) });
                        let _ = app.emit("chat-lookup", json!({ "id": id, "label": label }));
                        lookup = Some(label);
                        note = web::found_note(&query, &web::format_results(&found, web::RESULTS_CHARS_MAX));
                    }
                }
            }
        }
    }
    if talk {
        note.push_str(chat::TALK_NOTE);
    }
    if let Some(sys) = prompt[0]["content"].as_str().map(|c| format!("{c}{note}")) {
        prompt[0]["content"] = json!(sys);
    }
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Value>(64);
    if let Some(t) = &fixed {
        let _ = app.emit("chat-token", json!({ "id": id, "token": t }));
        drop(tx);
    } else if !STOP.load(Ordering::SeqCst) {
        let mut body = json!({ "messages": prompt, "enable_thinking": think.unwrap_or(false), "n_predict": -1, "dry_multiplier": 0.8, "dry_base": 1.75, "dry_allowed_length": 2, "dry_penalty_last_n": -1 });
        // Model settings from the window; link.rs keeps each value in range.
        for k in ["n_predict", "temperature", "top_p", "top_k", "min_p", "penalty_repeat", "seed"] {
            if let Some(v) = tuning.as_ref().map(|t| &t[k]).filter(|v| v.is_number()) {
                body[k] = v.clone();
            }
        }
        tauri::async_runtime::spawn(link::chat(port, api_key, body, tx));
    }
    let mut reply = fixed.unwrap_or_default();
    let (mut tokens, mut first_ms) = (0usize, 0i64);
    while let Some(l) = rx.recv().await {
        // Stop: leave the loop; dropping rx ends the stream, and the part already written is kept.
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        if let Some(e) = l["error"].as_str() {
            return Err(e.to_string());
        }
        if let Some(t) = l["token"].as_str() {
            if tokens == 0 {
                first_ms = now_ms();
            }
            tokens += 1;
            reply.push_str(t);
            // Talk: the app ends a long answer at a sentence end, as on the phone. Dropping rx stops the model.
            if let Some(cut) = chat::talk_cut(chat::answer(&reply), &text).filter(|_| talk) {
                reply = cut;
                break;
            }
            let _ = app.emit("chat-token", json!({ "id": id, "token": t }));
        }
        if l["done"] == true {
            reply = l["content"].as_str().unwrap_or("").to_string();
            if l["context_full"] == true && chat::answer(&reply).is_empty() {
                return Err("The model ran out of room before it could answer. Turn off Think, start a new chat, or pick a bigger context window in Model settings.".into());
            }
        }
    }
    // out_tokens and tps are the phone's own message columns, so they sync; secs (time to the first word) stays here.
    let tps = chat::stats(tokens, first_ms, now_ms());
    let secs = if tokens > 0 { ((first_ms - sent_ms) / 1000).max(1) } else { 0 };
    let mut m = message(&shared, &id, "assistant", chat::answer(&reply))?;
    m.data["out_tokens"] = json!(tokens);
    m.data["tps"] = json!(tps);
    m.data["secs"] = json!(secs);
    // The search line above the reply; only the desktop shows it (the phone keeps its own cards).
    if let Some(l) = &lookup {
        m.data["lookup"] = json!(l);
    }
    let content = m.data["content"].clone();
    put(&shared, m)?;
    extra::count_usage(&shared.data_dir, sent_ms, &model, tokens);
    Ok(json!({ "id": id, "content": content, "tokens": tokens, "tps": tps, "secs": secs, "lookup": lookup }))
}

#[tauri::command]
fn wipe_synced(shared: tauri::State<'_, Arc<Shared>>) -> Result<(), String> {
    let _ = std::fs::remove_file(shared.data_dir.join("usage.jsonl"));
    shared.store.lock().map_err(|_| "The synced data is not available.".to_string())?.wipe().map_err(|e| e.to_string())
}

// Start with the computer: the Run key on Windows, a login item on Mac, an autostart entry on Linux.
#[tauri::command]
fn autostart(app: tauri::AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let a = app.autolaunch();
    if on { a.enable() } else { a.disable() }.map_err(|e| e.to_string())
}

// The Obsidian vault folder the phone may read and add to (owner, 2026-12-17).
#[tauri::command]
fn vault_folder(shared: tauri::State<'_, Arc<Shared>>) -> Option<String> {
    tasks::vault_path(&shared.data_dir).map(|p| p.display().to_string())
}

#[tauri::command]
fn commands_on(shared: tauri::State<'_, Arc<Shared>>) -> bool {
    tasks::commands_allowed(&shared.data_dir)
}

// A switch kept as a file that exists while it is on.
fn flag(f: PathBuf, on: bool) -> Result<(), String> {
    if on { std::fs::write(f, b"1") } else { std::fs::remove_file(f).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }) }.map_err(|e| e.to_string())
}

#[tauri::command]
fn set_commands(shared: tauri::State<'_, Arc<Shared>>, on: bool) -> Result<(), String> {
    flag(shared.data_dir.join(tasks::COMMANDS_FILE), on)
}

// "Reach me away from home" and "Keep this computer awake while away mode is on" (Phase 4+5, Track A).
#[tauri::command]
async fn away_mode(shared: tauri::State<'_, Arc<Shared>>) -> Result<Value, String> {
    Ok(json!({ "on": relay::away_on(&shared.data_dir), "awake": relay::awake_on(&shared.data_dir), "state": *shared.relay_state.lock().await }))
}

#[tauri::command]
fn set_away(app: tauri::AppHandle, shared: tauri::State<'_, Arc<Shared>>, on: bool) -> Result<(), String> {
    away_to(&app, &shared, on)
}

// One switch for the Settings page and the tray menu, so both always show the same state.
fn away_to(app: &tauri::AppHandle, shared: &Shared, on: bool) -> Result<(), String> {
    flag(shared.data_dir.join(relay::AWAY_FILE), on)?;
    shared.relay_kick.notify_one();
    if let Some(item) = app.try_state::<AwayItem>() {
        let _ = item.0.set_checked(on);
    }
    let _ = app.emit("away-changed", on);
    Ok(())
}

// The tray menu's away check, kept so the Settings switch can update it.
struct AwayItem(tauri::menu::CheckMenuItem<tauri::Wry>);

fn show_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// Tray (design Phase 4, owner 2026-12-19): closing the window keeps Monk AI running so the phone can still use it.
fn tray(app: &tauri::App, shared: &Shared) -> tauri::Result<()> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let open = MenuItem::with_id(app, "open", "Open Monk AI", true, None::<&str>)?;
    let away = CheckMenuItem::with_id(app, "away", "Reach me away from home", true, relay::away_on(&shared.data_dir), None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", "Stop model", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Monk AI", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &away, &stop, &PredefinedMenuItem::separator(app)?, &quit])?;
    app.manage(AwayItem(away));
    let mut b = TrayIconBuilder::with_id("main").tooltip("Monk AI").menu(&menu).show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.on_menu_event(|app, e| match e.id().as_ref() {
        "open" => show_window(app),
        "away" => {
            let s = app.state::<Arc<Shared>>().inner().clone();
            let _ = away_to(app, &s, !relay::away_on(&s.data_dir));
        }
        "stop" => {
            let s = app.state::<Arc<Shared>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                let mut st = s.state.lock().await;
                st.server = None;
                st.model_name = None;
            });
        }
        "quit" => app.exit(0),
        _ => {}
    })
    .on_tray_icon_event(|tray, e| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
            show_window(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

#[tauri::command]
fn set_awake(shared: tauri::State<'_, Arc<Shared>>, on: bool) -> Result<(), String> {
    flag(shared.data_dir.join(relay::AWAKE_OFF_FILE), !on)
}

#[tauri::command]
fn set_vault(shared: tauri::State<'_, Arc<Shared>>, path: Option<String>) -> Result<(), String> {
    let file = shared.data_dir.join(tasks::VAULT_FILE);
    match path {
        None => std::fs::remove_file(file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }).map_err(|e| e.to_string()),
        Some(p) if std::path::Path::new(&p).is_dir() => std::fs::write(file, p).map_err(|e| e.to_string()),
        Some(_) => Err("That folder does not exist.".into()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--tray"])))
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // MONK_DATA_DIR: a separate data folder and key names, for a test copy that must not touch the real pairing.
            let test_dir = std::env::var("MONK_DATA_DIR").ok().map(PathBuf::from);
            let vault = keys::OsVault(if test_dir.is_some() { "Monk AI test" } else { "Monk AI" });
            let data_dir = match test_dir { Some(d) => d, None => app.path().app_data_dir()? };
            let resource_dir = app.path().resource_dir()?;
            let (pairing, src_a) = keys::load_or_create(&vault, "pairing", &data_dir);
            // The test copy writes its pairing code for the end-to-end check (never the real app).
            if std::env::var("MONK_DATA_DIR").is_ok() {
                let _ = std::fs::write(data_dir.join("pair-code.txt"), pair_code("127.0.0.1", &pairing));
            }
            let (storage, src_b) = keys::load_or_create(&vault, "storage", &data_dir);
            let store = store::Store::open(&data_dir.join("synced.db"), storage)?;
            let shared = Arc::new(Shared {
                key: Mutex::new(pairing),
                store: std::sync::Mutex::new(store),
                vault,
                key_source: if src_a == keys::KeySource::Os && src_b == keys::KeySource::Os { keys::KeySource::Os } else { keys::KeySource::File },
                replay: Mutex::new(link::Replay::default()),
                state: Mutex::new(St { server: None, model_name: None, loading: false }),
                link_error: Mutex::new(None),
                relay_state: Mutex::new("off".into()),
                relay_kick: tokio::sync::Notify::new(),
                data_dir,
                resource_dir,
            });
            // Test copy only (MONK_DATA_DIR): the phone's starter agents, so the agent switcher can be checked without a phone.
            if std::env::var("MONK_DATA_DIR").is_ok() && std::env::var("MONK_SEED_AGENTS").is_ok() {
                let starters = [("starter-writer", "Writer", "writer"), ("starter-researcher", "Researcher", "research"), ("starter-tutor", "Tutor", "tutor"), ("starter-coder", "Coder", "coder")];
                let recs: Vec<store::Record> = starters.iter().map(|(id, name, face)| store::Record { table: "assistants".into(), id: (*id).into(), updated_at: 1, deleted: 0, data: json!({ "name": name, "face": face, "instructions": format!("You are {name}. Keep answers short.") }) }).collect();
                if let Ok(mut st) = shared.store.lock() {
                    let _ = st.push(&recs);
                }
            }
            tray(app, &shared)?;
            app.manage(shared.clone());
            // Started with the computer: stay in the tray until opened.
            if std::env::args().any(|a| a == "--tray") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            tauri::async_runtime::spawn(link::serve(shared.clone()));
            tauri::async_runtime::spawn(relay::run(shared.clone()));
            relay::keep_awake(shared.data_dir.clone());
            // "--model <file.gguf>" starts a model at launch (used for testing and shortcuts).
            let args: Vec<String> = std::env::args().collect();
            if let Some(path) = args.iter().position(|a| a == "--model").and_then(|i| args.get(i + 1)).cloned() {
                let name = std::path::Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                tauri::async_runtime::spawn(async move {
                    shared.state.lock().await.loading = true;
                    let r = llama::start(&llama::binary_in(&shared.resource_dir), &PathBuf::from(&path), llama::CONTEXT_TOKENS).await;
                    let mut st = shared.state.lock().await;
                    st.loading = false;
                    if let Ok(s) = r {
                        st.server = Some(s);
                        st.model_name = Some(name);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
                // Say once per run where it went.
                static TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
                if !TOLD.swap(true, std::sync::atomic::Ordering::Relaxed) {
                    use tauri_plugin_notification::NotificationExt;
                    let _ = w.app_handle().notification().builder().title("Monk AI is still running").body("Your phone can keep using this computer. Find Monk AI in the tray, or quit it there.").show();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![extra::synced_list, extra::synced_save, extra::synced_delete, extra::usage_list, extra::news_search, extra::web_key_tail, extra::voice_delete, agent_list, memory_list, memory_delete, chat_stop, web_get, web_set, web_clear, pdf_text, voice_state, voice_get, transcribe, speak,status, start_model, stop_model, model_path, download, models_refresh, hf_search, hf_remember, new_pairing, autostart, set_autostart, chat_list, chat_open, chat_rename, chat_delete, chat_send, wipe_synced, import_model, remove_import, vault_folder, set_vault, commands_on, set_commands, away_mode, set_away, set_awake])
        .build(tauri::generate_context!())
        .expect("error while building Monk AI")
        // Closing the window stops llama-server too, so it never keeps the memory and port after Monk AI quits.
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(shared) = app.try_state::<Arc<Shared>>() {
                    shared.state.blocking_lock().server = None;
                }
            }
        });
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    // A Shared for tests: in-memory store, nothing written to the OS key store.
    pub fn shared(key: crypto::Key) -> Arc<Shared> {
        let dir = std::env::temp_dir().join(format!("monk-shared-{}", keys::new_key()[0..6].iter().map(|b| format!("{b:02x}")).collect::<String>()));
        Arc::new(Shared {
            key: Mutex::new(key),
            replay: Mutex::new(link::Replay::default()),
            state: Mutex::new(St { server: None, model_name: None, loading: false }),
            link_error: Mutex::new(None),
            store: std::sync::Mutex::new(store::Store::open(std::path::Path::new(":memory:"), [5u8; 32]).unwrap()),
            key_source: keys::KeySource::Os,
            vault: keys::OsVault("Monk AI test"),
            relay_state: Mutex::new("off".into()),
            relay_kick: tokio::sync::Notify::new(),
            data_dir: dir.clone(),
            resource_dir: dir,
        })
    }
}
