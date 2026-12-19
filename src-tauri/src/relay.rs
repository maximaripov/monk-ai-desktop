// Away from home (Phase 4+5, Track A): with "Reach me away from home" on, the computer holds one outbound WebSocket
// to the Monk relay (a Cloudflare Worker, ../relay). The phone's sealed requests arrive over it and go through the
// same link::answer as on the home network, so the key check, replay check and every command guard stay the same.
// The relay only ever sees sealed text. Frames (JSON text, see ../relay/src/index.js):
//   from the relay:  {n, more} pieces then {n, body}; {n, cancel} when the phone stopped
//   to the relay:    {n, ok} then {n, more} pieces and {n, line} per reply line, then {n, end}; {n, status: 401} to refuse
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};

use crate::{Shared, crypto::Key};

pub const AWAY_FILE: &str = "away-on";
pub const AWAKE_OFF_FILE: &str = "awake-off";
// The deployed Worker (deployed 2026-12-19 on the owner's OK). MONK_RELAY_URL overrides it, for example
// http://127.0.0.1:8787 under `wrangler dev`.
const RELAY_URL: &str = "https://monk-relay.arkanumdata.workers.dev";
const PIECE: usize = 256 * 1024;
const MAX_BODY: usize = 16 * 1024 * 1024;

pub fn relay_url() -> Option<String> {
    let u = std::env::var("MONK_RELAY_URL").unwrap_or_else(|_| RELAY_URL.to_string());
    (!u.is_empty()).then_some(u.trim_end_matches('/').to_string())
}

pub fn away_on(dir: &Path) -> bool {
    dir.join(AWAY_FILE).exists()
}

// "Keep this computer awake while away mode is on": on unless switched off (owner, 2026-12-18).
pub fn awake_on(dir: &Path) -> bool {
    !dir.join(AWAKE_OFF_FILE).exists()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

// Both devices derive these from the pairing key; the relay checks hash(token) == room and keeps no secret.
pub fn token(key: &Key) -> String {
    let mut h = Sha512::new();
    h.update(b"monk-relay-v1");
    h.update(key);
    hex(&h.finalize())[..64].to_string()
}

pub fn room(token: &str) -> String {
    hex(&Sha512::digest(token.as_bytes()))[..64].to_string()
}

// One text as frames: {n, more} pieces, then {n, [last]: the rest}. Sealed lines are base64, so byte cuts are safe;
// the char-boundary check keeps any other text whole.
pub fn frames(n: u64, last: &str, text: &str) -> Vec<String> {
    let mut out = vec![];
    let mut i = 0;
    while text.len() - i > PIECE {
        let mut j = i + PIECE;
        while !text.is_char_boundary(j) {
            j -= 1;
        }
        out.push(json!({ "n": n, "more": &text[i..j] }).to_string());
        i = j;
    }
    out.push(json!({ "n": n, last: &text[i..] }).to_string());
    out
}

async fn set_state(shared: &Shared, s: &str) {
    *shared.relay_state.lock().await = s.to_string();
}

// Runs for the app's life: connects while away mode is on, with backoff after failures. relay_kick (the switch,
// a new pairing) ends the current connection so the next one uses the new settings and key.
pub async fn run(shared: Arc<Shared>) {
    let mut backoff = 1u64;
    loop {
        let url = relay_url();
        if !away_on(&shared.data_dir) || url.is_none() {
            set_state(&shared, if url.is_none() { "not-set-up" } else { "off" }).await;
            backoff = 1;
            let _ = tokio::time::timeout(Duration::from_secs(5), shared.relay_kick.notified()).await;
            continue;
        }
        set_state(&shared, "connecting").await;
        let started = Instant::now();
        let kicked = match session(&shared, &url.unwrap()).await {
            Ok(()) => true,
            Err(e) => {
                set_state(&shared, &format!("offline: {e}")).await;
                false
            }
        };
        if kicked || started.elapsed() > Duration::from_secs(60) {
            backoff = 1;
        }
        if !kicked {
            let _ = tokio::time::timeout(Duration::from_secs(backoff), shared.relay_kick.notified()).await;
            backoff = (backoff * 2).min(60);
        }
    }
}

// Ok when kicked (settings changed), Err when the connection failed or dropped.
async fn session(shared: &Arc<Shared>, base: &str) -> Result<(), String> {
    let t = token(&*shared.key.lock().await);
    let ws_base = base.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1);
    let mut req = format!("{ws_base}/room/{}/desktop", room(&t)).into_client_request().map_err(|e| e.to_string())?;
    req.headers_mut().insert("authorization", HeaderValue::from_str(&format!("Bearer {t}")).map_err(|e| e.to_string())?);
    let (ws, _) = tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async(req))
        .await
        .map_err(|_| "the relay did not answer".to_string())?
        .map_err(|e| e.to_string())?;
    set_state(shared, "connected").await;
    let (mut sink, mut stream) = ws.split();
    let (out_tx, mut out_rx) = mpsc::channel::<String>(256);
    let mut tasks: HashMap<u64, tokio::task::AbortHandle> = HashMap::new();
    let mut parts: HashMap<u64, String> = HashMap::new();
    let mut ping = tokio::time::interval(Duration::from_secs(30));
    let mut heard = Instant::now();
    let result = loop {
        tokio::select! {
            _ = shared.relay_kick.notified() => break Ok(()),
            Some(f) = out_rx.recv() => {
                if let Err(e) = sink.send(Message::Text(f.into())).await {
                    break Err(e.to_string());
                }
            }
            _ = ping.tick() => {
                // The relay answers "ping" with "pong" without waking up; silence this long means the link is dead.
                if heard.elapsed() > Duration::from_secs(75) {
                    break Err("the relay stopped answering".into());
                }
                if let Err(e) = sink.send(Message::Text("ping".into())).await {
                    break Err(e.to_string());
                }
            }
            msg = stream.next() => {
                let text = match msg {
                    Some(Ok(Message::Text(t))) => t,
                    Some(Ok(Message::Close(_))) | None => break Err("the relay closed the connection".into()),
                    Some(Err(e)) => break Err(e.to_string()),
                    Some(Ok(_)) => continue,
                };
                heard = Instant::now();
                let Ok(f) = serde_json::from_str::<Value>(&text) else { continue };
                let Some(n) = f["n"].as_u64() else { continue };
                if let Some(p) = f["more"].as_str() {
                    let part = parts.entry(n).or_default();
                    part.push_str(p);
                    if part.len() > MAX_BODY {
                        parts.remove(&n);
                    }
                } else if let Some(b) = f["body"].as_str() {
                    let body = parts.remove(&n).unwrap_or_default() + b;
                    tasks.retain(|_, h| !h.is_finished());
                    tasks.insert(n, tokio::spawn(answer_one(shared.clone(), n, body, out_tx.clone())).abort_handle());
                } else if f["cancel"] == true {
                    // Dropping the reply channel stops the model, as when the phone hangs up at home.
                    if let Some(h) = tasks.remove(&n) {
                        h.abort();
                    }
                }
            }
        }
    };
    for h in tasks.values() {
        h.abort();
    }
    let _ = sink.close().await;
    result
}

pub(crate) async fn answer_one(shared: Arc<Shared>, n: u64, body: String, out: mpsc::Sender<String>) {
    let Some((key, rid, mut rx)) = crate::link::answer(&shared, &body).await else {
        let _ = out.send(json!({ "n": n, "status": 401 }).to_string()).await;
        return;
    };
    if out.send(json!({ "n": n, "ok": true }).to_string()).await.is_err() {
        return;
    }
    while let Some(v) = rx.recv().await {
        for f in frames(n, "line", &crate::link::seal_line(&key, &rid, v)) {
            if out.send(f).await.is_err() {
                return;
            }
        }
    }
    let _ = out.send(json!({ "n": n, "end": true }).to_string()).await;
}

// Windows sleep is held off per thread, so one plain thread owns the request for as long as it is wanted.
// shortcut: Windows only (the owner's computer); macOS would need `caffeinate`, add it with a Mac build.
pub fn keep_awake(data_dir: std::path::PathBuf) {
    std::thread::spawn(move || {
        let mut on = false;
        loop {
            let want = away_on(&data_dir) && awake_on(&data_dir);
            if want != on {
                #[cfg(windows)]
                unsafe {
                    use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
                    SetThreadExecutionState(if want { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
                }
                on = want;
            }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    // Same values the Worker (relay/test/protocol.test.js) and the phone (src/computer/relay.test.ts) expect.
    #[test]
    fn token_and_room_match_the_shared_fixture() {
        let t = token(&[1u8; 32]);
        assert_eq!(t, "2941508cdce8ab957987a7b5cd6705c69db7394e43ab5adf18d8b1edaa683041");
        assert_eq!(room(&t), "d3ef3f9a269547c3766d60e9b864f76894d82f82f33da90f5dd1b50739ba2775");
    }

    #[test]
    fn frames_split_and_join_back() {
        let text = "x".repeat(PIECE * 2 + 3);
        let f: Vec<Value> = frames(4, "line", &text).iter().map(|s| serde_json::from_str(s).unwrap()).collect();
        assert_eq!(f.len(), 3);
        let joined = format!("{}{}{}", f[0]["more"].as_str().unwrap(), f[1]["more"].as_str().unwrap(), f[2]["line"].as_str().unwrap());
        assert_eq!(joined, text);
        assert_eq!(frames(1, "line", "é"), vec![json!({ "n": 1, "line": "é" }).to_string()]);
    }

    #[tokio::test]
    async fn relay_requests_go_through_the_same_checks_as_home() {
        let shared = crate::tests::shared([1u8; 32]);
        let (tx, mut rx) = mpsc::channel(16);
        let req = json!({ "t": crate::now_ms(), "id": "r1", "op": "info", "body": {} }).to_string();
        let sealed = crate::crypto::seal(&[1u8; 32], req.as_bytes());
        answer_one(shared.clone(), 9, sealed.clone(), tx.clone()).await;
        let ok: Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
        assert_eq!(ok, json!({ "n": 9, "ok": true }));
        let line: Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
        let plain = crate::crypto::open(&[1u8; 32], line["line"].as_str().unwrap()).unwrap();
        let v: Value = serde_json::from_slice(&plain).unwrap();
        assert_eq!(v["rid"], "r1");
        assert_eq!(v["ready"], false);
        assert_eq!(serde_json::from_str::<Value>(&rx.recv().await.unwrap()).unwrap()["end"], true);
        // The same request again is a replay; a box under another key does not open.
        answer_one(shared.clone(), 10, sealed, tx.clone()).await;
        assert_eq!(serde_json::from_str::<Value>(&rx.recv().await.unwrap()).unwrap(), json!({ "n": 10, "status": 401 }));
        answer_one(shared, 11, crate::crypto::seal(&[2u8; 32], req.as_bytes()), tx).await;
        assert_eq!(serde_json::from_str::<Value>(&rx.recv().await.unwrap()).unwrap()["status"], 401);
    }
}
