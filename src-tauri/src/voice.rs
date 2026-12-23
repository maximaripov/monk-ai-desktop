// Dictate and talk, as on the phone: Whisper base hears the user, Supertonic 3 speaks as Monk (voice M2, sid 6),
// both offline. The phone runs them through sherpa-onnx in the app; here the bundled sherpa-onnx programs run
// them (src-tauri/sherpa, from scripts/fetch-sherpa.mjs). The models download on first use, pinned to exact files.
use std::path::{Path, PathBuf};
use std::time::Duration;

use regex::Regex;
use serde_json::Value;

pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub bytes: u64,
}

macro_rules! hf {
    ($repo:literal, $rev:literal, $name:literal, $bytes:literal) => {
        ModelFile { name: $name, url: concat!("https://huggingface.co/", $repo, "/resolve/", $rev, "/", $name), bytes: $bytes }
    };
}

// Whisper base, int8, as ONNX for sherpa-onnx (the phone runs the same model as a whisper.cpp file).
pub const SPEECH: [ModelFile; 3] = [
    hf!("csukuangfj/sherpa-onnx-whisper-base", "bb53ee204431c90d314c1cc08d28d23e5b7927cc", "base-encoder.int8.onnx", 29_120_534),
    hf!("csukuangfj/sherpa-onnx-whisper-base", "bb53ee204431c90d314c1cc08d28d23e5b7927cc", "base-decoder.int8.onnx", 130_672_026),
    hf!("csukuangfj/sherpa-onnx-whisper-base", "bb53ee204431c90d314c1cc08d28d23e5b7927cc", "base-tokens.txt", 816_730),
];

// The other sizes, picked on the Model page: faster, or better at hearing.
pub const TINY: [ModelFile; 3] = [
    hf!("csukuangfj/sherpa-onnx-whisper-tiny", "65176e2deb88badc814a94058666cadccc29b61c", "tiny-encoder.int8.onnx", 12_937_772),
    hf!("csukuangfj/sherpa-onnx-whisper-tiny", "65176e2deb88badc814a94058666cadccc29b61c", "tiny-decoder.int8.onnx", 89_855_401),
    hf!("csukuangfj/sherpa-onnx-whisper-tiny", "65176e2deb88badc814a94058666cadccc29b61c", "tiny-tokens.txt", 816_730),
];
pub const SMALL: [ModelFile; 3] = [
    hf!("csukuangfj/sherpa-onnx-whisper-small", "8f3c18b358db4d1f2fc1eae49d75cd20989e4309", "small-encoder.int8.onnx", 112_442_483),
    hf!("csukuangfj/sherpa-onnx-whisper-small", "8f3c18b358db4d1f2fc1eae49d75cd20989e4309", "small-decoder.int8.onnx", 262_226_114),
    hf!("csukuangfj/sherpa-onnx-whisper-small", "8f3c18b358db4d1f2fc1eae49d75cd20989e4309", "small-tokens.txt", 816_730),
];
pub const TURBO: [ModelFile; 3] = [
    hf!("csukuangfj/sherpa-onnx-whisper-turbo", "2ca6ff69fc878651b770880507669577ac41c2ff", "turbo-encoder.int8.onnx", 674_716_297),
    hf!("csukuangfj/sherpa-onnx-whisper-turbo", "2ca6ff69fc878651b770880507669577ac41c2ff", "turbo-decoder.int8.onnx", 361_080_764),
    hf!("csukuangfj/sherpa-onnx-whisper-turbo", "2ca6ff69fc878651b770880507669577ac41c2ff", "turbo-tokens.txt", 816_730),
];

// Supertonic 3 int8, the phone's Monk voice (the same files as sherpa-onnx-supertonic-3-tts-int8-2026-05-11).
pub const VOICE: [ModelFile; 6] = [
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "duration_predictor.int8.onnx", 3_700_147),
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "text_encoder.int8.onnx", 36_416_150),
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "vector_estimator.int8.onnx", 78_400_833),
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "vocoder.int8.onnx", 25_991_073),
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "tts.json", 8_253),
    hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "unicode_indexer.bin", 262_144),
];
// voice.bin holds the ten preset voices; it is listed apart only because the phone picked one by number.
pub const VOICE_STYLES: ModelFile = hf!("csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11", "cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4", "voice.bin", 517_168);
// The owner's pick on the phone (2026-12-18): voice M2.
pub const MONK_SID: u32 = 6;

pub fn files(kind: &str) -> Vec<&'static ModelFile> {
    match kind {
        "speech" => SPEECH.iter().collect(),
        "speech-tiny" => TINY.iter().collect(),
        "speech-small" => SMALL.iter().collect(),
        "speech-turbo" => TURBO.iter().collect(),
        "voice" => VOICE.iter().chain(std::iter::once(&VOICE_STYLES)).collect(),
        _ => vec![],
    }
}

pub fn dir(data_dir: &Path, kind: &str) -> PathBuf {
    data_dir.join("voice").join(kind)
}

pub fn ready(data_dir: &Path, kind: &str) -> bool {
    let d = dir(data_dir, kind);
    let f = files(kind);
    !f.is_empty() && f.iter().all(|m| std::fs::metadata(d.join(m.name)).map(|x| x.len() == m.bytes).unwrap_or(false))
}

// The picked speech model when it is here, else any that is.
pub fn speech_kind(data_dir: &Path, picked: &str) -> Option<&'static str> {
    let all = ["speech", "speech-turbo", "speech-small", "speech-tiny"];
    all.iter().find(|k| **k == picked && ready(data_dir, k)).or_else(|| all.iter().find(|k| ready(data_dir, k))).copied()
}

pub fn program(resource_dir: &Path, name: &str) -> PathBuf {
    resource_dir.join("sherpa").join("bin").join(if cfg!(windows) { format!("{name}.exe") } else { name.to_string() })
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

pub fn speech_args(model: &Path, kind: &str, wav: &Path, lang: &str) -> Vec<String> {
    let size = kind.strip_prefix("speech-").unwrap_or("base");
    vec![
        format!("--whisper-encoder={}", s(&model.join(format!("{size}-encoder.int8.onnx")))),
        format!("--whisper-decoder={}", s(&model.join(format!("{size}-decoder.int8.onnx")))),
        format!("--tokens={}", s(&model.join(format!("{size}-tokens.txt")))),
        format!("--whisper-language={lang}"),
        "--num-threads=4".into(),
        s(wav),
    ]
}

pub fn voice_args(model: &Path, out: &Path, text: &str, sid: u32) -> Vec<String> {
    let f = |n: &str| s(&model.join(n));
    vec![
        format!("--supertonic-duration-predictor={}", f("duration_predictor.int8.onnx")),
        format!("--supertonic-text-encoder={}", f("text_encoder.int8.onnx")),
        format!("--supertonic-vector-estimator={}", f("vector_estimator.int8.onnx")),
        format!("--supertonic-vocoder={}", f("vocoder.int8.onnx")),
        format!("--supertonic-tts-json={}", f("tts.json")),
        format!("--supertonic-unicode-indexer={}", f("unicode_indexer.bin")),
        format!("--supertonic-voice-style={}", f("voice.bin")),
        format!("--sid={}", if sid < 10 { sid } else { MONK_SID }),
        "--lang=en".into(),
        "--num-threads=4".into(),
        format!("--output-filename={}", s(out)),
        text.to_string(),
    ]
}

// Whisper's language code from the computer's ('en-US' -> 'en'); auto-detect is unreliable on short clips.
pub fn language(locale: &str) -> String {
    let l = locale.split(['-', '_']).next().unwrap_or("").to_lowercase();
    if (2..=3).contains(&l.len()) && l.chars().all(|c| c.is_ascii_lowercase()) {
        l
    } else {
        "en".into()
    }
}

// sherpa-onnx-offline prints one JSON line a file on stdout; its "text" is what was said.
pub fn heard(stdout: &str) -> String {
    let raw = stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).find_map(|v| v["text"].as_str().map(str::to_string)).unwrap_or_default();
    clean_transcript(&raw)
}

// The phone's cleanTranscript: Whisper's notes for sounds, like [BLANK_AUDIO], (music) or *laughs*, are never words.
pub fn clean_transcript(raw: &str) -> String {
    let t = Regex::new(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*").unwrap().replace_all(raw, " ");
    Regex::new(r"\s+").unwrap().replace_all(&t, " ").trim().to_string()
}

pub async fn run(program: &Path, args: &[String]) -> Result<String, String> {
    if !program.exists() {
        return Err("The speech programs are missing from this install.".into());
    }
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(Duration::from_secs(120), cmd.output()).await.map_err(|_| "Speech took too long.".to_string())?.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("Speech could not run.".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_said_comes_from_the_json_line() {
        assert_eq!(heard("{\"lang\": \"\", \"text\": \" Hello there. [BLANK_AUDIO]\", \"timestamps\": []}\n"), "Hello there.");
        assert_eq!(heard("nothing"), "");
        assert_eq!(clean_transcript(" (music) *laughs* hi  you "), "hi you");
    }

    #[test]
    fn languages_and_files() {
        assert_eq!(language("en-US"), "en");
        assert_eq!(language("de_DE"), "de");
        assert_eq!(language(""), "en");
        assert_eq!(files("speech").len(), 3);
        assert_eq!(files("voice").len(), 7);
        assert!(files("speech").iter().all(|f| f.url.starts_with("https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/bb53ee2")));
        let a = voice_args(Path::new("m"), Path::new("o.wav"), "Hi.", 6);
        assert!(voice_args(Path::new("m"), Path::new("o.wav"), "Hi.", 99).contains(&"--sid=6".to_string()));
        for k in ["speech-tiny", "speech-small", "speech-turbo"] {
            let size = &k[7..];
            assert!(files(k).len() == 3 && files(k).iter().all(|f| f.name.starts_with(size)));
            assert!(speech_args(Path::new("m"), k, Path::new("a.wav"), "en")[0].ends_with(&format!("{size}-encoder.int8.onnx")));
        }
        assert_eq!(speech_kind(Path::new("nowhere"), "speech"), None);
        assert!(a.contains(&"--sid=6".to_string()) && a.last().unwrap() == "Hi.");
        assert!(!ready(Path::new("nowhere"), "speech"));
    }
}

// The whole voice path with the real programs and models: Monk says a sentence, Whisper hears it.
// Run: cargo test voice_round_trip -- --ignored --nocapture (downloads about 305 MB once into target/voice-test).
#[cfg(test)]
mod round_trip {
    use super::*;

    #[test]
    #[ignore]
    fn voice_round_trip() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let data = root.join("target").join("voice-test");
        tauri::async_runtime::block_on(async {
            for kind in ["speech", "speech-tiny", "voice"] {
                let d = dir(&data, kind);
                std::fs::create_dir_all(&d).unwrap();
                for m in files(kind) {
                    let p = d.join(m.name);
                    if std::fs::metadata(&p).map(|x| x.len() == m.bytes).unwrap_or(false) {
                        continue;
                    }
                    let b = reqwest::get(m.url).await.unwrap().bytes().await.unwrap();
                    assert_eq!(b.len() as u64, m.bytes, "{}", m.name);
                    std::fs::write(&p, &b).unwrap();
                }
                assert!(ready(&data, kind));
            }
            let wav = data.join("said.wav");
            let _ = std::fs::remove_file(&wav);
            let t = std::time::Instant::now();
            run(&program(root, "sherpa-onnx-offline-tts"), &voice_args(&dir(&data, "voice"), &wav, "The weather in Paris is sunny today.", MONK_SID)).await.unwrap();
            println!("spoke in {:?}, {} bytes", t.elapsed(), std::fs::metadata(&wav).unwrap().len());
            for kind in ["speech", "speech-tiny"] {
            let t = std::time::Instant::now();
            let out = run(&program(root, "sherpa-onnx-offline"), &speech_args(&dir(&data, kind), kind, &wav, "en")).await.unwrap();
            let said = heard(&out).to_lowercase();
            println!("{kind} heard in {:?}: {said}", t.elapsed());
            assert!(said.contains("weather") && said.contains("paris"), "{said}");
            }
        });
    }
}
