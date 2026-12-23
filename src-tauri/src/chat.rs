// Plan 7b: the chat window on the computer. It reads the synced memories and agents and stores its chats as
// records, so they sync to the phone like chats made there. This prompt is the desktop's own, kept short.
use rand::Rng;
use serde_json::{Value, json};

use crate::store::Record;

const MAX_FACTS: usize = 60;

// Talk is a conversation, not a document (phone's voice/talk.ts, 2026-12-22).
pub const TALK_NOTE: &str = "\n\nThe user is talking with you out loud, like a phone call. Reply the way a person would: one to three short sentences with only the main point, in plain spoken words. No lists, headings, bold, emoji or links. If there is more to say, offer it in one short question instead of saying it all.";

// Small models ignore "keep it short", so the app ends the answer itself: at the first sentence end past the word
// limit. None while there is room for more.
pub fn talk_cut(answer: &str, user_text: &str) -> Option<String> {
    // A story or a letter was asked for in full, so it gets longer.
    let piece = regex::Regex::new(r"(?i)\b(story|poem|song|speech|letter|email|recipe)\b").ok()?;
    // "Dr." and "3." do not end a sentence.
    let not_end = regex::Regex::new(r"(?i)(\b(dr|mr|mrs|ms|st|vs|etc|e\.g|i\.e)|\b\d+)\.$").ok()?;
    let most = if piece.is_match(user_text) { 160 } else { 40 };
    let chars: Vec<(usize, char)> = answer.char_indices().collect();
    for (i, &(at, c)) in chars.iter().enumerate() {
        let mut j = i + 1;
        let end = if ".!?".contains(c) {
            while j < chars.len() && "\"')*".contains(chars[j].1) {
                j += 1;
            }
            chars.get(j).filter(|x| x.1.is_whitespace()).map(|x| x.0)
        } else if !c.is_whitespace() && c != ':' && chars.get(j).is_some_and(|x| x.1 == '\n') {
            Some(at + c.len_utf8())
        } else {
            None
        };
        if let Some(end) = end {
            let so_far = answer[..end].trim();
            if !not_end.is_match(so_far) && so_far.split_whitespace().count() >= most {
                return Some(so_far.to_string());
            }
        }
    }
    None
}

// Same shape as the phone's ids: base-36 milliseconds, a dash, 8 random base-36 characters.
pub fn new_id(now_ms: i64) -> String {
    const A: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut n = now_ms.max(0) as u64;
    let mut head = vec![];
    loop {
        head.push(A[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    head.reverse();
    let mut rng = rand::thread_rng();
    let tail: String = (0..8).map(|_| A[rng.gen_range(0..36)] as char).collect();
    format!("{}-{tail}", String::from_utf8(head).unwrap_or_default())
}

// A chat's name: its first words, like the phone's fallbackTitle (40 characters, cut at a word).
pub fn title_from(text: &str) -> String {
    let s = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= 40 {
        return if s.is_empty() { "New chat".into() } else { s };
    }
    let cut: String = s.chars().take(40).collect();
    let cut = match cut.rfind(' ') {
        Some(i) if i > 0 => cut[..i].to_string(),
        _ => cut,
    };
    format!("{cut}…")
}

fn s<'a>(r: &'a Record, k: &str) -> &'a str {
    r.data[k].as_str().unwrap_or("")
}

// memories: every live memory; agent: the chat's agent, if any; history: the chat's live messages, oldest first.
pub fn build_prompt(memories: &[Record], agent: Option<&Record>, history: &[Record], model: &str) -> Vec<Value> {
    let mut system = format!("You are Monk AI, a private assistant running on the user's own computer with {model}. Be brief and helpful.");
    let agent_id = agent.map(|a| a.id.as_str());
    // Shared facts, plus this chat's agent's own; never another agent's (same rule as the phone's listMemories).
    let mut facts: Vec<&Record> = memories
        .iter()
        .filter(|m| m.deleted == 0 && !s(m, "fact").is_empty())
        .filter(|m| match m.data["assistant_id"].as_str() {
            None => true,
            Some(a) => Some(a) == agent_id,
        })
        .collect();
    facts.sort_by_key(|m| std::cmp::Reverse(m.data["created_at"].as_i64().unwrap_or(0)));
    if !facts.is_empty() {
        system.push_str("\n\nFacts the user told you before, in their words (\"I\" and \"my\" mean the user):");
        for m in facts.iter().take(MAX_FACTS) {
            system.push_str(&format!("\n- {}", s(m, "fact")));
        }
    }
    if let Some(a) = agent {
        if !s(a, "instructions").is_empty() {
            system.push_str(&format!("\n\nInstructions for this chat:\n{}", s(a, "instructions")));
        }
    }
    let mut out = vec![json!({ "role": "system", "content": system })];
    for m in history.iter().filter(|m| m.deleted == 0) {
        let role = s(m, "role");
        if role == "user" || role == "assistant" {
            out.push(json!({ "role": role, "content": s(m, "content") }));
        }
    }
    out
}

// A message made here comes after every message already in the chat, even when this computer's clock is behind the
// phone's: the phone's rewind removes messages from a time on, so order must follow the chat (sync review, 2026-12-12).
pub fn next_created_at(now: i64, history: &[crate::store::Record]) -> i64 {
    let last = history.iter().filter_map(|r| r.data["created_at"].as_i64()).max().unwrap_or(i64::MIN);
    now.max(last.saturating_add(1))
}

// The answer without a reasoning model's "<think>…</think>" block, as the phone's splitThinking does:
// a lone "</think>" also ends the thought, and an unclosed block has no answer yet.
pub fn answer(text: &str) -> &str {
    if let Some(i) = text.find("</think>") {
        return text[i + "</think>".len()..].trim();
    }
    if text.trim_start().starts_with("<think>") {
        return "";
    }
    text.trim()
}

// Speed under a reply, as the phone counts it: tokens over the time since the first token, to one decimal.
pub fn stats(tokens: usize, first_ms: i64, end_ms: i64) -> f64 {
    let ms = end_ms - first_ms;
    if ms <= 0 { 0.0 } else { (tokens as f64 * 10_000.0 / ms as f64).round() / 10.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn talk_ends_at_a_sentence_past_the_limit() {
        let long = format!("{}end. And more", "word ".repeat(40));
        assert_eq!(talk_cut(&long, "hi").unwrap(), format!("{}end.", "word ".repeat(40)));
        assert_eq!(talk_cut("Short answer. More", "hi"), None);
        assert_eq!(talk_cut(&format!("{}Dr. Smith", "word ".repeat(40)), "hi"), None);
        assert_eq!(talk_cut(&long, "tell me a story"), None);
    }

    #[test]
    fn answer_drops_the_think_block() {
        assert_eq!(answer("<think>\n\n</think>\n\nprint(1)"), "print(1)");
        assert_eq!(answer("weighing it</think> 4"), "4");
        assert_eq!(answer("<think>still going"), "");
        assert_eq!(answer(" plain "), "plain");
    }

    #[test]
    fn speed_is_tokens_over_time_since_the_first_token() {
        assert_eq!(stats(48, 1000, 3000), 24.0);
        assert_eq!(stats(5, 1000, 1000), 0.0);
    }

    fn rec(table: &str, id: &str, deleted: u8, data: Value) -> Record {
        Record { table: table.into(), id: id.into(), updated_at: 1, deleted, data }
    }

    #[test]
    fn plain_chat_prompt_leaves_out_agent_only_memories() {
        let mems = [
            rec("memories", "a", 0, json!({ "fact": "I like tea", "assistant_id": null, "created_at": 1 })),
            rec("memories", "b", 0, json!({ "fact": "My deadlift is 100kg", "assistant_id": "coach", "created_at": 2 })),
        ];
        let plain = build_prompt(&mems, None, &[], "Qwen3 8B")[0]["content"].as_str().unwrap().to_string();
        assert!(plain.contains("I like tea") && !plain.contains("deadlift"));
        let coach = rec("assistants", "coach", 0, json!({ "name": "Coach", "instructions": "Be tough.", "own_memory": 1 }));
        let with = build_prompt(&mems, Some(&coach), &[], "Qwen3 8B")[0]["content"].as_str().unwrap().to_string();
        assert!(with.contains("deadlift") && with.contains("Be tough.") && with.contains("Qwen3 8B"));
    }

    #[test]
    fn deleted_memories_are_left_out() {
        let mems = [rec("memories", "a", 1, json!({ "fact": "gone", "created_at": 1 }))];
        assert!(!build_prompt(&mems, None, &[], "m")[0]["content"].as_str().unwrap().contains("gone"));
    }

    #[test]
    fn history_follows_the_system_message() {
        let h = [
            rec("messages", "1", 0, json!({ "role": "user", "content": "hi" })),
            rec("messages", "2", 1, json!({ "role": "assistant", "content": "" })),
        ];
        let p = build_prompt(&[], None, &h, "m");
        assert_eq!(p.len(), 2);
        assert_eq!(p[1], json!({ "role": "user", "content": "hi" }));
    }

    #[test]
    fn new_chat_title_is_the_first_words_of_the_first_message() {
        assert_eq!(title_from("  hi  "), "hi");
        assert_eq!(title_from("what day of the week was november 22 1983 and why"), "what day of the week was november 22…");
    }

    #[test]
    fn ids_look_like_the_phones() {
        let id = new_id(1_797_000_000_000);
        let (head, tail) = id.split_once('-').unwrap();
        assert_eq!(i64::from_str_radix(head, 36).unwrap(), 1_797_000_000_000);
        assert_eq!(tail.len(), 8);
    }

    #[test]
    fn a_new_message_comes_after_the_chat_even_with_a_slow_clock() {
        let m = |at: i64| crate::store::Record { table: "messages".into(), id: format!("m{at}"), updated_at: at, deleted: 0, data: serde_json::json!({ "created_at": at }) };
        assert_eq!(next_created_at(1_000, &[m(5_000), m(4_000)]), 5_001);
        assert_eq!(next_created_at(9_000, &[m(5_000)]), 9_000);
        assert_eq!(next_created_at(9_000, &[]), 9_000);
    }
}
