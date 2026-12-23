// Search Hugging Face from the Model page, like Jan. Only the typed words go out. Same rules as the phone's hfSearch.ts.
use std::time::Duration;

use serde_json::Value;

use crate::catalog::{good, Model, Projector};

const API: &str = "https://huggingface.co/api/models";

// People write this field by hand: some give a list.
fn text(v: &Value) -> Option<String> {
    let t = match v {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", "),
        _ => v.as_str().unwrap_or("").to_string(),
    };
    Some(t.trim().to_string()).filter(|t| !t.is_empty())
}

// A whole model needs about a tenth of a byte per parameter, even at 1 bit. Less than its name says ("35B") is a part.
fn too_small(repo: &str, bytes: u64) -> bool {
    regex::Regex::new(r"(?i)(?:^|[-_.x])(\d+(?:\.\d+)?)B(?:[^a-z0-9]|$)")
        .ok()
        .and_then(|re| re.captures(repo)?[1].parse::<f64>().ok())
        .is_some_and(|billions| (bytes as f64) < billions * 1e8)
}

// A Hugging Face repo as a row on the page, or None when it has no single file this app can use.
fn to_model(info: &Value) -> Option<Model> {
    let repo_id = info["id"].as_str()?;
    let sha = info["sha"].as_str()?;
    let (org, repo) = repo_id.split_once('/')?;
    // gated is false, or how to ask for access.
    if !matches!(info["gated"], Value::Null | Value::Bool(false)) {
        return None;
    }
    let files: Vec<(&str, u64)> = info["siblings"]
        .as_array()?
        .iter()
        .filter_map(|f| Some((f["rfilename"].as_str()?, f["size"].as_u64()?)))
        .filter(|(n, size)| n.to_lowercase().ends_with(".gguf") && !n.contains('/') && *size > 0)
        .collect();
    // A LoRA is an add-on for another model, not one that runs by itself.
    if regex::Regex::new(r"(?i)(^|[-_.])loras?([-_.]|$)").ok()?.is_match(repo) {
        return None;
    }
    // Add-ons and helper files for another model. None of them runs by itself.
    let part = regex::Regex::new(r"(?i)(^|[-_.])(loras?|draft|mtp|ple|dflash\d*|imatrix|mmproj)([-_.]|$)|-of-\d+").ok()?;
    let is_proj = |n: &str| n.to_lowercase().contains("mmproj");
    let models: Vec<_> = files.iter().filter(|(n, size)| !is_proj(n) && !n.to_lowercase().contains("imatrix") && !part.is_match(n) && !too_small(repo, *size)).collect();
    let (file, bytes) = **["q4_k_m", "q4_0", "q4", "q5", "q8", ""].iter().find_map(|q| models.iter().find(|(n, _)| n.to_lowercase().contains(q)))?;
    let projs: Vec<_> = files.iter().filter(|(n, _)| is_proj(n)).collect();
    let proj = projs.iter().find(|(n, _)| n.to_lowercase().contains("q8")).or(projs.first());
    let at = |f: &str| format!("https://huggingface.co/{repo_id}/resolve/{sha}/{f}");
    let lower = repo.to_lowercase();
    let short = &repo[..lower.strip_suffix("gguf").map_or(repo.len(), |s| s.trim_end_matches(['-', '_', '.']).len())];
    let slug: String = format!("{short}-{org}").to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' { c } else { '-' }).take(50).collect();
    let all = bytes + proj.map_or(0, |p| p.1);
    let mut tags = vec![];
    if proj.is_some() {
        tags.push("vision".to_string());
    }
    if info["gguf"]["chat_template"].as_str().is_some_and(|t| t.contains("enable_thinking") || t.contains("<think>")) {
        tags.push("thinking".to_string());
    }
    let m = Model {
        // Part of the version keeps two repos with the same long name apart.
        id: format!("{slug}-{}-hf", sha.get(..6)?),
        name: short.replace(['-', '_'], " "),
        tier: "smart".into(),
        file_bytes: bytes,
        required_memory_bytes: all * 6 / 5 + 300_000_000,
        url: at(file),
        license: text(&info["cardData"]["license_name"]).or_else(|| text(&info["cardData"]["license"])).unwrap_or_else(|| "Licence not stated".into()),
        tags,
        not_recommended: None,
        mmproj: proj.map(|p| Projector { url: at(p.0), file_bytes: p.1 }),
        auto: true,
        added: None,
        retired: true,
        apps: Default::default(),
        by: Some(org.into()),
    };
    good(&m).then_some(m)
}

pub async fn search(words: &str) -> Result<Vec<Model>, String> {
    const DOWN: &str = "Hugging Face did not answer. Check your connection.";
    let words: String = words.trim().chars().take(80).collect();
    let http = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|_| DOWN)?;
    let get = |url: String, query: Vec<(&'static str, String)>| {
        let r = http.get(url).query(&query);
        async move { r.send().await.ok()?.error_for_status().ok()?.json::<Value>().await.ok() }
    };
    // Vision models have another label at Hugging Face.
    let list = |label: &str, n: u8| {
        get(API.into(), vec![("search", words.clone()), ("filter", "gguf".into()), ("pipeline_tag", label.into()), ("sort", "downloads".into()), ("direction", "-1".into()), ("limit", n.to_string())])
    };
    let (chat, vision) = futures_util::future::join(list("text-generation", 10), list("image-text-to-text", 5)).await;
    if chat.is_none() && vision.is_none() {
        return Err(DOWN.into());
    }
    let ids: Vec<String> = [chat, vision].into_iter().flatten().flat_map(|v| v.as_array().cloned().unwrap_or_default()).filter_map(|m| m["id"].as_str().map(String::from)).collect();
    let infos = futures_util::future::join_all(ids.iter().map(|id| get(format!("{API}/{id}"), vec![("blobs", "true".into())]))).await;
    Ok(infos.iter().flatten().filter_map(to_model).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn repo(files: Value) -> Value {
        json!({ "id": "maker/Cool-2B-GGUF", "sha": "a".repeat(40), "gated": false, "siblings": files })
    }

    #[test]
    fn a_repo_becomes_a_row_with_its_best_file_and_photo_part() {
        let m = to_model(&repo(json!([{ "rfilename": "cool-Q8_0.gguf", "size": 2_900_000_000u64 }, { "rfilename": "cool-Q4_K_M.gguf", "size": 1_500_000_000u64 }, { "rfilename": "mmproj-F16.gguf", "size": 800_000_000 }]))).unwrap();
        assert_eq!((m.name.as_str(), m.file_bytes, m.mmproj.unwrap().file_bytes), ("Cool 2B", 1_500_000_000, 800_000_000));
        assert!(m.url.ends_with(&format!("/resolve/{}/cool-Q4_K_M.gguf", "a".repeat(40))));
    }

    #[test]
    fn gated_split_or_strange_repos_are_left_out() {
        let one = json!([{ "rfilename": "x-Q4_0.gguf", "size": 1_500_000_000u64 }]);
        let mut gated = repo(one.clone());
        gated["gated"] = json!("manual");
        assert!(to_model(&gated).is_none());
        assert!(to_model(&repo(json!([{ "rfilename": "x-Q4_0-00001-of-00002.gguf", "size": 1_500_000_000u64 }]))).is_none());
        assert!(to_model(&repo(json!([{ "rfilename": "../x-Q4_0.gguf", "size": 1_500_000_000u64 }]))).is_none());
        let mut odd = repo(one);
        odd["sha"] = json!("main");
        assert!(to_model(&odd).is_none());
    }

    #[test]
    fn an_add_on_is_never_the_model() {
        let info = |id: &str, files: Value| json!({ "id": id, "sha": "a".repeat(40), "cardData": { "license": ["mit", "other"] }, "siblings": files });
        let f = |n: &str, size: u64| json!({ "rfilename": n, "size": size });
        // The 35B that showed as 1 GB on the phone (2026-12-23).
        assert!(to_model(&info("a/Big-35B-A3B-GGUF", json!([f("big-lora-Q4_0.gguf", 110_000_000), f("big-Q8_0.gguf", 900_000_000), f("mmproj-f16.gguf", 900_000_000)]))).is_none());
        assert!(to_model(&info("a/Big-LoRA-GGUF", json!([f("x-Q4_0.gguf", 2_000_000_000)]))).is_none());
        let m = to_model(&info("a/Small-3B-GGUF", json!([f("small-draft-Q4_K_M.gguf", 900_000_000), f("small-Q4_0.gguf", 1_900_000_000)]))).unwrap();
        assert_eq!((m.file_bytes, m.license.as_str()), (1_900_000_000, "mit, other"));
    }

    // Real network: cargo test --lib real_search -- --ignored
    #[tokio::test]
    #[ignore]
    async fn real_search() {
        for words in ["qwen3 1.7b", "ministral", "35b a3b uncensored"] {
            let r = search(words).await.unwrap();
            for m in &r {
                println!("{} | {} | {} | {} | {}", m.name, m.by.as_deref().unwrap_or(""), m.file_bytes, m.license, m.id);
            }
            assert!(!r.is_empty(), "{words}");
        }
    }
}
