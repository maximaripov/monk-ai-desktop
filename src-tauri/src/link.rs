// The phone's way in: one HTTP endpoint on the local network. Requests and every streamed line are
// secretboxes under the paired key; anything else gets 401. Old or replayed requests are refused.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::{Router, body::Body, extract::{DefaultBodyLimit, State}, http::StatusCode, response::Response, routing::post};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::{Shared, crypto};

pub const PORT: u16 = 47100;
const MAX_AGE_MS: i64 = 120_000;

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[derive(Default)]
pub struct Replay(HashMap<String, i64>);

impl Replay {
    // True the first time an id is seen inside the time window.
    pub fn fresh(&mut self, id: &str, t: i64, now: i64) -> bool {
        if (now - t).abs() > MAX_AGE_MS || id.is_empty() || id.len() > 64 {
            return false;
        }
        self.0.retain(|_, seen| now - *seen <= 2 * MAX_AGE_MS);
        self.0.insert(id.to_string(), now).is_none()
    }
}

pub fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/monk/v1", post(handle))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(shared)
}

fn deny() -> Response {
    Response::builder().status(StatusCode::UNAUTHORIZED).body(Body::empty()).unwrap()
}

// Every line carries the request id (rid), so the phone can refuse replies replayed from another request.
fn lines(key: crypto::Key, rid: String, rx: tokio::sync::mpsc::Receiver<Value>) -> Response {
    let stream = tokio_stream_from(rx).map(move |mut v| {
        v["rid"] = json!(rid);
        Ok::<_, std::convert::Infallible>(format!("{}\n", crypto::seal(&key, v.to_string().as_bytes())))
    });
    Response::builder().header("content-type", "text/plain").header("cache-control", "no-store").body(Body::from_stream(stream)).unwrap()
}

fn tokio_stream_from(mut rx: tokio::sync::mpsc::Receiver<Value>) -> impl futures_util::Stream<Item = Value> {
    futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx))
}

async fn handle(State(shared): State<Arc<Shared>>, body: String) -> Response {
    let key = *shared.key.lock().await;
    let Some(plain) = crypto::open(&key, &body) else { return deny() };
    let Ok(req) = serde_json::from_slice::<Value>(&plain) else { return deny() };
    let (id, t) = (req["id"].as_str().unwrap_or(""), req["t"].as_i64().unwrap_or(0));
    if !shared.replay.lock().await.fresh(id, t, now_ms()) {
        return deny();
    }
    let (tx, rx) = tokio::sync::mpsc::channel::<Value>(64);
    match req["op"].as_str() {
        Some("info") => {
            let st = shared.state.lock().await;
            let _ = tx.try_send(json!({ "model": st.model_name, "contextTokens": crate::llama::CONTEXT_TOKENS, "ready": st.server.is_some() }));
        }
        Some("chat") => {
            let target = shared.state.lock().await.server.as_ref().map(|s| (s.port, s.api_key.clone()));
            let Some((port, api_key)) = target else {
                let _ = tx.try_send(json!({ "error": "No model is running on the computer." }));
                return lines(key, id.to_string(), rx);
            };
            let body = req["body"].clone();
            tokio::spawn(chat(port, api_key, body, tx));
        }
        _ => return deny(),
    }
    lines(key, id.to_string(), rx)
}

// Only these fields are passed to llama-server; the phone cannot set anything else (paths, slots, grammar files).
fn to_openai(b: &Value) -> Value {
    let mut out = json!({ "stream": true, "stream_options": { "include_usage": true } });
    for k in ["messages", "tools", "tool_choice", "temperature", "response_format"] {
        if !b[k].is_null() {
            out[k] = b[k].clone();
        }
    }
    out["max_tokens"] = json!(b["n_predict"].as_u64().unwrap_or(1024).min(4096));
    out["chat_template_kwargs"] = json!({ "enable_thinking": b["enable_thinking"].as_bool().unwrap_or(false) });
    // JSON output: a thinking model's <think> breaks the grammar, so have llama-server take the thought out first.
    if !b["response_format"].is_null() {
        out["reasoning_format"] = json!("deepseek");
    }
    out
}

async fn chat(port: u16, api_key: String, body: Value, tx: tokio::sync::mpsc::Sender<Value>) {
    let url = format!("http://127.0.0.1:{port}/v1/chat/completions");
    let res = match reqwest::Client::new().post(url).bearer_auth(api_key).json(&to_openai(&body)).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let _ = tx.send(json!({ "error": format!("The computer's model refused the request ({}).", r.status().as_u16()) })).await;
            return;
        }
        Err(_) => {
            let _ = tx.send(json!({ "error": "The computer's model is not answering." })).await;
            return;
        }
    };
    let mut content = String::new();
    let mut calls: Vec<Value> = Vec::new();
    let mut usage = json!({});
    let mut buf = String::new();
    let mut stream = res.bytes_stream();
    while let Some(Ok(chunk)) = stream.next().await {
        buf.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(i) = buf.find('\n') {
            let line = buf[..i].trim().to_string();
            buf.drain(..=i);
            let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
            if data == "[DONE]" {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
            if v["usage"].is_object() {
                usage = v["usage"].clone();
            }
            let delta = &v["choices"][0]["delta"];
            if let Some(t) = delta["content"].as_str() {
                content.push_str(t);
                // The phone stopped listening (Stop or gone): dropping the stream stops llama-server.
                if tx.send(json!({ "token": t })).await.is_err() {
                    return;
                }
            }
            // Tool calls arrive in pieces by index; join name and argument pieces.
            for d in delta["tool_calls"].as_array().into_iter().flatten() {
                let idx = d["index"].as_u64().unwrap_or(0) as usize;
                while calls.len() <= idx {
                    calls.push(json!({ "type": "function", "function": { "name": "", "arguments": "" } }));
                }
                let c = &mut calls[idx];
                if let Some(id) = d["id"].as_str() {
                    c["id"] = json!(id);
                }
                for f in ["name", "arguments"] {
                    if let Some(p) = d["function"][f].as_str() {
                        let joined = format!("{}{}", c["function"][f].as_str().unwrap_or(""), p);
                        c["function"][f] = json!(joined);
                    }
                }
            }
        }
    }
    let _ = tx
        .send(json!({
            "done": true,
            "content": content,
            "tool_calls": calls,
            "tokens_evaluated": usage["prompt_tokens"].as_u64().unwrap_or(0),
            "tokens_predicted": usage["completion_tokens"].as_u64().unwrap_or(0),
        }))
        .await;
}

pub async fn serve(shared: Arc<Shared>) {
    let Ok(listener) = tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await else {
        *shared.link_error.lock().await = Some(format!("Port {PORT} is in use. Close the other Monk AI window."));
        return;
    };
    let _ = axum::serve(listener, router(shared)).await;
}

pub type ReplayLock = Mutex<Replay>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_refuses_repeats_and_old_requests() {
        let mut r = Replay::default();
        assert!(r.fresh("a", 1_000_000, 1_000_000));
        assert!(!r.fresh("a", 1_000_000, 1_000_500));
        assert!(!r.fresh("b", 1_000_000, 1_000_000 + MAX_AGE_MS + 1));
        assert!(!r.fresh("", 1_000_000, 1_000_000));
    }

    #[test]
    fn only_allowed_fields_reach_llama_server() {
        let b = json!({ "messages": [], "n_predict": 99999, "enable_thinking": true, "slot_id": 3, "model": "/etc/passwd" });
        let o = to_openai(&b);
        assert_eq!(o["max_tokens"], 4096);
        assert_eq!(o["chat_template_kwargs"]["enable_thinking"], true);
        assert!(o["slot_id"].is_null() && o["model"].is_null());
        assert!(o["reasoning_format"].is_null());
        let j = to_openai(&json!({ "messages": [], "response_format": { "type": "json_schema" } }));
        assert_eq!(j["reasoning_format"], "deepseek");
    }
}

