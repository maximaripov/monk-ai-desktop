// Runs llama.cpp's llama-server as a child process, bound to 127.0.0.1 only. The phone never reaches it
// directly: it goes through the encrypted link in link.rs.
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub const CONTEXT_TOKENS: u32 = 8192;
const CONTEXTS: [u32; 3] = [8192, 16_384, 32_768];

// Only the sizes the Model settings offer; anything else is the usual one.
pub fn context_or_default(asked: Option<u32>) -> u32 {
    asked.filter(|n| CONTEXTS.contains(n)).unwrap_or(CONTEXT_TOKENS)
}

pub struct Server {
    child: Child,
    pub port: u16,
    // A fresh key each launch, so other programs and web pages on this PC cannot use the server on 127.0.0.1.
    pub api_key: String,
    // True when the model was started with its image projector, so it can read photos.
    pub can_see: bool,
    pub context: u32,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn free_port() -> std::io::Result<u16> {
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

pub async fn start(binary: &Path, model: &Path, context: u32) -> Result<Server, String> {
    // An imported model's file may have moved since it was remembered.
    if !model.exists() {
        return Err("Model file not found.".into());
    }
    let port = free_port().map_err(|e| e.to_string())?;
    let api_key: String = {
        use rand::RngCore;
        let mut b = [0u8; 24];
        rand::rngs::OsRng.fill_bytes(&mut b);
        b.iter().map(|x| format!("{x:02x}")).collect()
    };
    let mut cmd = Command::new(binary);
    cmd.arg("-m").arg(model)
        .args(["-c", &context.to_string(), "--host", "127.0.0.1", "--port", &port.to_string()])
        // jinja: tool calling. reasoning none: thoughts stay in the text as <think>, which the phone already splits.
        .args(["--jinja", "--reasoning-format", "none", "-ngl", "99", "--api-key", &api_key])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // A vision model's image projector sits next to it as <name>.mmproj.gguf, downloaded with it.
    let mmproj = model.with_extension("mmproj.gguf");
    let can_see = mmproj.exists();
    if can_see {
        cmd.arg("--mmproj").arg(&mmproj);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd.spawn().map_err(|e| format!("llama-server could not start: {e}"))?;
    let mut server = Server { child, port, api_key, can_see, context };
    let health = format!("http://127.0.0.1:{port}/health");
    let started = Instant::now();
    let client = reqwest::Client::new();
    // Loading a big model can take a while; give up after two minutes.
    while started.elapsed() < Duration::from_secs(120) {
        // A file llama-server cannot read makes it exit: stop waiting then.
        if matches!(server.child.try_wait(), Ok(Some(_))) {
            return Err("This model could not be loaded. The file may be damaged or not supported.".into());
        }
        if let Ok(r) = client.get(&health).send().await {
            if r.status().is_success() {
                return Ok(server);
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("The model did not finish loading in two minutes.".into())
}

pub fn binary_in(resource_dir: &Path) -> PathBuf {
    resource_dir.join("llama").join(if cfg!(windows) { "llama-server.exe" } else { "llama-server" })
}

#[cfg(test)]
mod context_tests {
    #[test]
    fn only_the_offered_sizes_count() {
        assert_eq!(super::context_or_default(Some(16_384)), 16_384);
        assert_eq!(super::context_or_default(Some(1_000_000)), super::CONTEXT_TOKENS);
        assert_eq!(super::context_or_default(None), super::CONTEXT_TOKENS);
    }
}

#[cfg(test)]
mod missing_file_tests {
    // Review of model import: a remembered model whose file is gone must fail at once, not after two minutes.
    #[tokio::test]
    async fn a_missing_model_file_fails_at_once() {
        let t = std::time::Instant::now();
        let r = super::start(std::path::Path::new("llama-server-not-here"), std::path::Path::new("gone.gguf"), super::CONTEXT_TOKENS).await;
        assert_eq!(r.err().as_deref(), Some("Model file not found."));
        assert!(t.elapsed().as_secs() < 2);
    }
}
