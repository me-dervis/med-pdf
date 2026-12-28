//! Notları, form verisini ve klasör aramasını ilgilendiren araçlar.
use super::baglam::{Baglam, Cikti, message, png, read, report, round};
use crate::dizi;
use crate::dosya::{base, ext, write_atomic};
use crate::ileti::{hata, sayi};
use serde_json::{Value, json};
use std::collections::HashSet;

fn kind_name(k: &str) -> &str { match k { "highlight" => "Vurgu", "underline" => "Altı çizili", "strikeout" => "Üstü çizili", "ink" => "Çizim", "comment" => "Not", "text" => "Metin", "stamp" => "Damga", "shape" => "Şekil", "caret" => "Eklenecek metin", "file" => "Ekli dosya", _ => "İşaret" } }
fn form_name(k: &str) -> &'static str { match k { "fdf" => "FDF", "xfdf" => "XFDF", "csv" => "CSV", _ => "JSON" } }
fn day(t: &str) -> String { match t.strip_prefix("D:").and_then(|t| t.get(..8)) { Some(d) if d.bytes().all(|c| c.is_ascii_digit()) => format!("{}.{}.{}", &d[6..], &d[4..6], &d[..4]), _ => String::new() } }

fn save(c: &Baglam, e: &str, label: &str, bytes: &[u8], told: &str) -> Cikti {
    let Some(p) = c.save_as(&format!("{}.{e}", c.base()?), label, e)? else { return Ok(None) };
    write_atomic(&p, bytes)?;
    message(format!("{told}: {}", base(&p)))
}
pub fn summary(name: &str, notes: &[Value]) -> String {
    let mut lines = vec![format!("Not özeti: {name}"), format!("{} not", notes.len()), String::new()];
    fn line(lines: &mut Vec<String>, notes: &[Value], n: &Value, deep: usize) {
        let s = |k: &str| n[k].as_str().unwrap_or("");
        let about: Vec<String> = [s("author").to_string(), day(s("time"))].into_iter().filter(|x| !x.is_empty()).collect();
        let text = s("text").replace('\n', &format!("\n{}", "    ".repeat(deep + 1)));
        lines.push(format!("{}{}{}{}", "    ".repeat(deep), if deep > 0 { "Yanıt" } else { kind_name(s("kind")) }, if about.is_empty() { String::new() } else { format!(" ({})", about.join(", ")) }, if text.is_empty() { text } else { format!(": {text}") }));
        if deep < 8 { for r in notes.iter().filter(|r| r["page"] == n["page"] && r["replyTo"] == n["index"]) { line(lines, notes, r, deep + 1) } }
    }
    let mut page = None;
    for n in notes.iter().filter(|n| n["replyTo"].is_null()) {
        let p = n["page"].as_u64().unwrap_or(0);
        if page != Some(p) { if page.is_some() { lines.push(String::new()) } page = Some(p); lines.push(format!("Sayfa {}", p + 1)) }
        line(&mut lines, notes, n, 0);
    }
    lines.join("\n")
}
pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "exportNotes" => export(c, "exportNotes", "not kaydedildi"), "exportForm" => export(c, "exportForm", "alan kaydedildi"),
    "importNotes" => import_notes(c), "noteSummary" => note_summary(c), "snapshot" => snapshot(c), "folderSearch" => folder_search(c), "importForm" => import_form(c),
    "clearIndex" => { let _ = std::fs::remove_dir_all(c.ort.veri.join("arama-dizini")); message("Arama dizini silindi") }
    _ => return None
}) }
fn export(c: &Baglam, op: &str, told: &str) -> Cikti {
    let kind = c.str("format");
    let r = c.work(op, dizi![c.plain()?, &kind[..], c.doc()?.name()])?;
    save(c, &kind, form_name(&kind), &*r.get("bytes").bytes()?, &format!("{} {told}", r.v["count"]))
}
fn import_notes(c: &Baglam) -> Cikti {
    let data = read(&c.file()?)?;
    let mut told = String::new();
    let r = c.replace("", || {
        let r = c.work("importNotes", dizi![c.plain()?, data])?;
        told = format!("{} not eklendi{}", r.v["added"], if r.v["skipped"] == 0 { String::new() } else { format!(", {} not atlandı", r.v["skipped"]) });
        r.get("bytes").bytes()
    })?;
    Ok(r.map(|r| super::baglam::plus(r, json!({ "message": told }))))
}
fn note_summary(c: &Baglam) -> Cikti {
    let notes = c.doc()?.scan("notes")?;
    if notes.is_empty() { return hata("Bu belgede not yok.") }
    let (b, note) = super::belge_disi::text_pdf(c, &summary(&c.doc()?.name(), &notes))?;
    let r = c.open(&format!("{} notları.pdf", c.base()?), b)?;
    Ok(Some(if note.is_empty() { r } else { super::baglam::plus(r, json!({ "message": note })) }))
}
fn snapshot(c: &Baglam) -> Cikti {
    let (page, rect) = (c.page()?, c.rect()?);
    let s = c.sizes()?[page];
    let scale = (c.num("dpi")? / 72.0).min(5000.0 / s.width.max(s.height));
    let b = c.doc()?.motor.ask("render", dizi![page, scale])?;
    let (bw, bh, data) = (b.get("width").to::<usize>()?, b.get("height").to::<usize>()?, b.get("data").bytes()?);
    let at = |v: f64| round(v * scale).max(0.0) as usize;
    let (x, y) = (at(rect.x), at(rect.y));
    let (w, h) = (at(rect.w).min(bw.saturating_sub(x)), at(rect.h).min(bh.saturating_sub(y)));
    if w < 2 || h < 2 { return hata("Seçilen alan çok küçük.") }
    let px: Vec<u8> = (y..y + h).flat_map(|r| &data[(r * bw + x) * 4..(r * bw + x + w) * 4]).copied().collect();
    if c.str("to") == "file" { return save(c, "png", "PNG görüntüsü", &png(w, h, &px)?, "Görüntü kaydedildi") }
    c.ort.pencere.copy_image(w, h, px)?;
    message("Görüntü panoya kopyalandı")
}
fn folder_search(c: &Baglam) -> Cikti {
    let Some(folder) = c.folder("Aranacak klasörü seç") else { return Ok(None) };
    let q = c.str("query");
    let o = json!({ "matchCase": c.on("matchCase"), "accents": c.on("accents"), "word": c.on("word"), "near": c.on("near") });
    let r = c.work("searchFolder", dizi![json!(folder), &q[..], o, c.on("deep"), if c.on("keep") { json!(c.ort.veri.join("arama-dizini")) } else { Value::Null }])?.v;
    let none = vec![];
    let (hits, unread) = (r["hits"].as_array().unwrap_or(&none), r["unread"].as_array().unwrap_or(&none));
    let files: HashSet<&str> = hits.iter().filter_map(|h| h["file"].as_str()).collect();
    let mut lines = vec![json!({ "text": format!("{} PDF arandı{}", r["files"], if r["more"] == true { ". Sonuç çok fazla; yalnızca ilk bölümü gösteriliyor" } else { "" }), "state": "info" })];
    lines.extend(hits.iter().map(|h| json!({ "text": h["text"], "page": h["page"], "file": h["file"], "name": h["name"] })));
    if !unread.is_empty() { lines.push(json!({ "text": format!("Açılamayan ya da parolalı {} dosya aranmadı: {}{}", unread.len(), unread.iter().take(20).filter_map(Value::as_str).collect::<Vec<_>>().join(", "), if unread.len() > 20 { "…" } else { "" }), "state": "bad" })) }
    report(json!({ "title": if hits.is_empty() { format!("“{q}” bulunamadı") } else { format!("“{q}”: {} belgede {} sonuç", files.len(), hits.len()) }, "lines": lines }))
}
fn import_form(c: &Baglam) -> Cikti {
    let p = c.file()?;
    let values = c.work("readForm", dizi![read(&p)?, ext(&base(&p)), sayi(c.num("row")?)])?;
    let mut done = Value::Null;
    let r = c.replace("", || { let r = c.work("fillForm", dizi![c.plain()?, "", values.v.clone()])?; done = r.v["done"].clone(); r.get("bytes").bytes() })?;
    Ok(r.map(|r| super::baglam::plus(r, json!({ "message": format!("Dosyadaki {} değerden {done} tanesi forma yazıldı", values.list().len()) }))))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn summary_nests_replies() {
        let n = |page: u32, index: u32, to: Value, text: &str| json!({ "page": page, "index": index, "replyTo": to, "text": text, "kind": "comment", "author": "Ay", "time": "D:20260102101010" });
        assert_eq!(summary("a.pdf", &[n(0, 0, Value::Null, "bir\niki"), n(0, 1, json!(0), "tamam"), n(2, 0, Value::Null, "")]), "Not özeti: a.pdf\n3 not\n\nSayfa 1\nNot (Ay, 02.01.2026): bir\n    iki\n    Yanıt (Ay, 02.01.2026): tamam\n\nSayfa 3\nNot (Ay, 02.01.2026)");
    }
}
