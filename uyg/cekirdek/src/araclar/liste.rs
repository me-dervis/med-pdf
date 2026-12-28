//! Araç listesi. Kaynağı arayüzdeki `src/shared/tools.ts`; `uyg/betik/araclar.mjs` ile üretilir.
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::sync::LazyLock;

#[derive(Deserialize)]
pub struct Alan { pub key: String, #[serde(default)] pub label: String, pub kind: String, pub value: Option<Value>, pub when: Option<Vec<Value>>, #[serde(default)] pub required: bool, pub min: Option<f64>, pub max: Option<f64> }
#[derive(Deserialize)]
pub struct Arac { pub id: String, pub name: String, #[serde(default)] pub free: bool, #[serde(default)] pub batch: bool, #[serde(default)] pub fields: Vec<Alan> }
pub static ARACLAR: LazyLock<Vec<Arac>> = LazyLock::new(|| serde_json::from_str(include_str!("araclar.json")).expect("araç listesi"));
pub fn find(id: &str) -> Option<&'static Arac> { ARACLAR.iter().find(|t| t.id == id) }

pub fn visible(f: &Alan, v: &Value) -> bool { f.when.as_ref().is_none_or(|w| w[1..].contains(&v[w[0].as_str().unwrap_or("")])) }
fn default(f: &Alan) -> Value { f.value.clone().unwrap_or_else(|| match &f.kind[..] { "files" => json!([]), "check" => json!(false), _ => json!("") }) }
fn long(v: &Value) -> bool { v.to_string().encode_utf16().count() >= 20_000 }
/// Dışarıdan gelen adımlar: yalnızca toplu çalışabilen araçlar ve onların bilinen alanları kalır.
pub fn clean_steps(v: &Value, secrets: bool) -> Vec<Value> {
    v.as_array().into_iter().flatten().take(20).filter_map(|s| {
        let t = find(s.get("tool")?.as_str()?).filter(|t| t.batch)?;
        let mut values = Map::new();
        for f in &t.fields {
            let d = default(f);
            let x = s.get("values").and_then(|v| v.get(&f.key));
            let v = match x {
                _ if f.kind == "password" && !secrets => json!(""),
                Some(x) if std::mem::discriminant(x) == std::mem::discriminant(&d) && !long(x) => x.clone(),
                Some(x) if f.kind == "number" && x.is_string() => x.clone(),
                _ => d
            };
            values.insert(f.key.clone(), v);
        }
        Some(json!({ "tool": t.id, "values": values }))
    }).collect()
}
pub fn clean_recipes(v: &Value) -> Vec<Value> {
    v.as_array().into_iter().flatten().take(50).filter_map(|r| {
        let steps = clean_steps(r.get("steps")?, false);
        let name: String = r.get("name")?.as_str()?.trim().chars().take(60).collect();
        (!name.is_empty() && !steps.is_empty()).then(|| json!({ "name": name, "steps": steps }))
    }).collect()
}
/// "1-3, 7" metnini sıfırdan başlayan sayfa sıralarına çevirir; boş metin bütün sayfalardır.
pub fn parse_pages(text: &str, count: usize) -> Result<Vec<usize>, String> {
    if text.trim().is_empty() { return Ok((0..count).collect()) }
    let mut out = std::collections::BTreeSet::new();
    for part in text.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let n = |s: &str| if s.bytes().all(|c| c.is_ascii_digit()) { s.parse::<usize>().ok() } else { None };
        let range = match part.split_once('-') { None => n(part).map(|a| (a, a)), Some((a, b)) => n(a.trim()).zip(if b.trim().is_empty() { Some(count) } else { n(b.trim()) }) };
        match range { Some((a, b)) if a >= 1 && b >= a && b <= count => out.extend(a - 1..b), _ => return Err(format!("Sayfa aralığı anlaşılamadı: “{part}”. Belgede {count} sayfa var.")) }
    }
    Ok(out.into_iter().collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pages() {
        assert_eq!(parse_pages("1-3, 7", 9).unwrap(), [0, 1, 2, 6]);
        assert_eq!(parse_pages(" 8- ,2", 9).unwrap(), [1, 7, 8]);
        for bad in ["0", "3-2", "10", "a", "-3", "1-x"] { assert!(parse_pages(bad, 9).is_err(), "{bad}") }
    }
    #[test]
    fn steps_keep_only_known_fields() {
        let l = clean_steps(&json!([{ "tool": "watermark", "values": { "text": "A", "opacity": "30", "under": "x", "yabanci": 1 } }, { "tool": "batch" }, { "tool": "yok" }, null]), true);
        assert_eq!((l.len(), &l[0]["values"]["text"], &l[0]["values"]["under"], l[0]["values"].get("yabanci")), (1, &json!("A"), &json!(false), None));
        assert_eq!(clean_recipes(&json!([{ "name": " a ", "steps": l }, { "name": "", "steps": [] }])).len(), 1);
    }
}
