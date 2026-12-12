// Monk AI for your computer (Plan 7a): runs a bigger model with llama.cpp and lets the paired phone use it
// over the local network, end-to-end encrypted with a key shared by QR code.
mod crypto;
mod link;
mod llama;

use std::path::PathBuf;
use std::sync::Arc;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64URL};
use futures_util::StreamExt;
use rand::RngCore;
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
    data_dir: PathBuf,
    resource_dir: PathBuf,
}

// Bigger models than the phone can hold, pinned to exact files (same sources as the phone catalog).
const MODELS: &[(&str, &str, &str)] = &[
    ("qwen3-8b-q4", "Qwen3 8B", "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf"),
    ("llama-3.1-8b-q4", "Llama 3.1 8B", "https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/bf5b95e96dac0462e2a09145ec66cae9a3f12067/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf"),
    ("qwen3-4b-q4", "Qwen3 4B", "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf"),
];

fn new_key() -> crypto::Key {
    let mut k = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut k);
    k
}

fn key_path(dir: &PathBuf) -> PathBuf {
    dir.join("pairing.key")
}

// The pairing key lives in the app's own data folder. A new pairing replaces it, so old phones stop working.
fn load_or_create_key(dir: &PathBuf) -> crypto::Key {
    if let Ok(raw) = std::fs::read(key_path(dir)) {
        if let Ok(k) = <[u8; 32]>::try_from(raw.as_slice()) {
            return k;
        }
    }
    let k = new_key();
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(key_path(dir), k);
    k
}

fn models_dir(s: &Shared) -> PathBuf {
    s.data_dir.join("models")
}

fn pair_code(ip: &str, key: &crypto::Key) -> String {
    format!("monk1|{ip}|{}|{}", link::PORT, B64URL.encode(key))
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
    let downloaded: Vec<&str> = MODELS.iter().filter(|m| models_dir(&shared).join(format!("{}.gguf", m.0)).exists()).map(|m| m.0).collect();
    Ok(json!({
        "model": st.model_name,
        "running": st.server.is_some(),
        "loading": st.loading,
        "ip": ip,
        "port": link::PORT,
        "code": code,
        "qr": qr_svg(&code),
        "linkError": *shared.link_error.lock().await,
        "models": MODELS.iter().map(|m| json!({ "id": m.0, "name": m.1, "downloaded": downloaded.contains(&m.0) })).collect::<Vec<_>>(),
    }))
}

#[tauri::command]
async fn start_model(shared: tauri::State<'_, Arc<Shared>>, path: String, name: String) -> Result<(), String> {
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
    let r = llama::start(&llama::binary_in(&shared.resource_dir), &PathBuf::from(&path)).await;
    let mut st = shared.state.lock().await;
    st.loading = false;
    let server = r?;
    st.server = Some(server);
    st.model_name = Some(name);
    Ok(())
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
    MODELS.iter().find(|m| m.0 == id).ok_or("unknown model")?;
    Ok(models_dir(&shared).join(format!("{id}.gguf")).to_string_lossy().into_owned())
}

#[tauri::command]
async fn download(app: tauri::AppHandle, shared: tauri::State<'_, Arc<Shared>>, id: String) -> Result<String, String> {
    let (_, _, url) = *MODELS.iter().find(|m| m.0 == id).ok_or("unknown model")?;
    let dir = models_dir(&shared);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let done = dir.join(format!("{id}.gguf"));
    let part = dir.join(format!("{id}.gguf.part"));
    let res = reqwest::get(url).await.map_err(|_| "Download failed. Check your connection.")?;
    if !res.status().is_success() {
        return Err(format!("Download failed ({}).", res.status().as_u16()));
    }
    let total = res.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
    let mut got: u64 = 0;
    let mut last = 0u64;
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
    tokio::fs::rename(&part, &done).await.map_err(|e| e.to_string())?;
    Ok(done.to_string_lossy().into_owned())
}

#[tauri::command]
async fn new_pairing(shared: tauri::State<'_, Arc<Shared>>) -> Result<(), String> {
    let k = new_key();
    std::fs::write(key_path(&shared.data_dir), k).map_err(|e| e.to_string())?;
    *shared.key.lock().await = k;
    Ok(())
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let resource_dir = app.path().resource_dir()?;
            let shared = Arc::new(Shared {
                key: Mutex::new(load_or_create_key(&data_dir)),
                replay: Mutex::new(link::Replay::default()),
                state: Mutex::new(St { server: None, model_name: None, loading: false }),
                link_error: Mutex::new(None),
                data_dir,
                resource_dir,
            });
            app.manage(shared.clone());
            tauri::async_runtime::spawn(link::serve(shared.clone()));
            // "--model <file.gguf>" starts a model at launch (used for testing and shortcuts).
            let args: Vec<String> = std::env::args().collect();
            if let Some(path) = args.iter().position(|a| a == "--model").and_then(|i| args.get(i + 1)).cloned() {
                let name = std::path::Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                tauri::async_runtime::spawn(async move {
                    shared.state.lock().await.loading = true;
                    let r = llama::start(&llama::binary_in(&shared.resource_dir), &PathBuf::from(&path)).await;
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
        .invoke_handler(tauri::generate_handler![status, start_model, stop_model, model_path, download, new_pairing, autostart, set_autostart])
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
