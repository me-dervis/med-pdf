//! Baskı ve standart araçları ile belgenin görünmeyen içerikleri.
use super::baglam::{Baglam, Cikti, message, report};
use super::sayfa::MM;
use crate::dizi;
use crate::dosya::{base, write_atomic};
use crate::ileti::{Deger, hata, sayi};
use crate::surec::Surum;
use serde_json::{Value, json};

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "preflight" => (|| report(c.work("preflight", dizi![c.plain()?, c.str("profile")])?.v))(),
    "scripts" | "dests" | "fullInfo" => (|| report(c.work(id, dizi![c.plain()?])?.v))(),
    "pdfa" => pdfa(c),
    "pageBox" => (|| c.edit(json!({ "type": "box", "box": c.str("box"), "pages": c.pages()?, "inset": c.num("inset")? * MM }), "Baskı sınırı yazıldı"))(),
    "dropScripts" => c.replace("JavaScript ve kendiliğinden çalışan işlemler silindi", || c.work("sanitize", dizi![c.plain()?, json!({ "meta": false, "scripts": true, "files": false, "notes": false, "links": false, "forms": false })])?.bytes()),
    "media" => media(c), "xfa" => xfa(c),
    "addDest" => c.replace("Hedef eklendi", || c.work("addDest", dizi![c.plain()?, c.str("name").trim(), c.page()?, c.rect()?.y])?.bytes()),
    _ => return None
}) }
fn pdfa(c: &Baglam) -> Cikti {
    let part = if c.str("part") == "3" { 3usize } else { 2 };
    if !c.allowed()? { return Ok(None) }
    let r = c.work("toPdfA", dizi![c.plain()?, part])?;
    let list = |k: &str| r.v[k].as_array().cloned().unwrap_or_default();
    let of = |s: &str| list("lines").into_iter().filter(|l| l["state"] == s).collect::<Vec<Value>>();
    let mut told = vec![];
    if let Some(first) = list("pictures").first() { told.push(json!({ "text": format!("{} sayfa görüntüye çevrildi (gömülmemiş yazı tipi ya da CMYK renk). Yazıları aranabilir kaldı, notları ve bağlantıları kalktı.", list("pictures").len()), "page": first, "state": "info" })) }
    told.extend(list("dropped").iter().map(|t| json!({ "text": format!("Çıkarıldı: {}", t.as_str().unwrap_or("")), "state": "info" })));
    if r.get("bytes").is_null() { return report(json!({ "title": "PDF/A’ya çevrilemedi; belge değişmedi", "lines": ([of("bad"), told].concat()) })) }
    let bytes = r.get("bytes").bytes()?;
    let state = c.doc()?.replace(|| Ok(Surum { bytes, password: String::new() }))?;
    Ok(Some(json!({ "state": state, "message": format!("PDF/A-{part}b oldu"), "report": { "title": format!("PDF/A-{part}b oldu, ön denetimden geçti"), "lines": ([told, of("info"), of("ok")].concat()) } })))
}
/// Ses ve video penceresinden çağrılır: `index` sıradaki ögeyi kaydeder.
fn media(c: &Baglam) -> Cikti {
    let i = c.num("index")?;
    let m: Deger = c.work("media", dizi![c.plain()?, sayi(i)])?.at(i as usize);
    let Ok(data) = m.get("data").bytes() else { return hata("İçerik bulunamadı.") };
    let name = m.v["name"].as_str().unwrap_or("ortam").to_string();
    let Some(p) = c.save_as(&name, "Ortam dosyası", name.rsplit('.').next().unwrap())? else { return Ok(None) };
    write_atomic(&p, &data)?;
    message(format!("{} kaydedildi", base(&p)))
}
fn xfa(c: &Baglam) -> Cikti {
    let whole = c.str("what") == "all";
    let b = c.work("xfa", dizi![c.plain()?, whole])?;
    if b.is_null() { return hata("Bu belgede XFA verisi yok.") }
    let Some(p) = c.save_as(&format!("{}{}.xml", c.base()?, if whole { " - xfa" } else { " - veri" }), "XML", "xml")? else { return Ok(None) };
    write_atomic(&p, &*b.bytes()?)?;
    message(format!("{} kaydedildi", base(&p)))
}
