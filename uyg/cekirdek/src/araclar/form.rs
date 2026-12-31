//! Yazı, nesne, form alanı ve barkod araçları.
use super::baglam::{Alan, Baglam, Cikti};
use super::sayfa::{MM, decorate};
use crate::dizi;
use crate::ileti::{Deger, Sonuc, hata};
use qrcodegen::{QrCode, QrCodeEcc, QrSegment, Version};
use serde_json::{Value, json};

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "editText" => (|| { let r = c.rect()?; c.edit(json!({ "type": "replaceText", "page": c.page()?, "x": r.x, "y": r.y, "text": c.str("text"), "size": c.num("size")?, "color": c.color()?, "fit": c.on("fit") }), if c.str("text").trim().is_empty() { "Yazı silindi" } else { "Yazı değiştirildi" }) })(),
    "removeObject" => (|| { let r = c.rect()?; c.edit(json!({ "type": "removeAt", "page": c.page()?, "x": r.x, "y": r.y, "only": c.str("only") }), "Silindi") })(),
    "moveObject" => (|| { let r = c.rect()?; c.edit(json!({ "type": "moveAt", "page": c.page()?, "x": r.x, "y": r.y, "dx": c.num("dx")? * MM, "dy": c.num("dy")? * MM, "scale": c.num("scale")? / 100.0, "angle": c.num("angle")? }), "Nesne değiştirildi") })(),
    "addField" => add_field(c), "removeField" => remove_field(c), "barcode" => barcode(c),
    // Katman panelinden çağrılır; seçim, belgedeki sırayla 1 ve 0'dır.
    "layers" => c.replace("", || c.work("setLayers", dizi![c.plain()?, json!(c.str("on").chars().map(|x| x == '1').collect::<Vec<_>>())])?.bytes()),
    _ => return None
}) }
fn split(s: &str, by: &[char]) -> Vec<String> { s.split(by).map(str::trim).filter(|x| !x.is_empty()).map(String::from).collect() }
fn add_field(c: &Baglam) -> Cikti {
    let kind = c.str("kind");
    let o = json!({ "kind": kind, "name": c.str("name").trim(), "label": c.str("label").trim(), "options": split(&c.str("options"), &['\n', '\r']), "value": c.str(if kind == "radio" { "choice" } else { "value" }).trim(), "required": c.on("required"), "readOnly": c.on("readOnly"), "multiline": c.on("multiline"),
        "max": c.some("max"), "size": c.some("size"), "align": c.str("align"), "calc": if kind == "text" { c.str("calc") } else { String::new() }, "of": split(&c.str("of"), &[',', ';', '\n']), "digits": c.some("digits") });
    let (page, rect) = (c.page()?, c.rect()?);
    c.replace("Alan eklendi", || c.work("addField", dizi![c.plain()?, page, json!(rect), o])?.bytes())
}
fn remove_field(c: &Baglam) -> Cikti {
    let (m, r) = (c.doc()?.motor.ask("marks", dizi![c.page()?])?.v, c.rect()?);
    let hit = |f: &&Value| serde_json::from_value::<Alan>(f["rect"].clone()).is_ok_and(|q| r.x >= q.x && r.x <= q.x + q.w && r.y >= q.y && r.y <= q.y + q.h);
    let Some(name) = m["fields"].as_array().into_iter().flatten().rfind(hit).and_then(|f| f["name"].as_str()) else { return hata("Burada form alanı yok.") };
    c.replace(&format!("“{name}” alanı silindi"), || c.work("removeField", dizi![c.plain()?, name])?.bytes())
}
fn barcode(c: &Baglam) -> Cikti {
    let mut text = c.str("text");
    if c.str("from") == "form" {
        let one = |v: &Value| match v { Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","), v => super::baglam::text(v) };
        let v: Vec<String> = c.work("formValues", dizi![c.plain()?])?.list().iter().map(|f| format!("{}={}", f.v["name"].as_str().unwrap_or(""), one(&f.v["value"]))).collect();
        if v.is_empty() { return hata("Bu belgede form alanı yok.") }
        text = v.join("\n");
    } else if text.trim().is_empty() { return hata("Barkoda yazılacak metni yaz.") }
    let rect = c.rect()?;
    let mut items: Vec<Deger> = vec![json!({ "kind": "box", "rect": rect, "color": [255, 255, 255] }).into()];
    items.extend(bars(&c.str("kind"), &text, rect)?.into_iter().map(|r| json!({ "kind": "box", "rect": r, "color": [0, 0, 0] }).into()));
    let e = decorate(c, "barcode", &[c.page()?], false, |_, _| Ok(items.clone()))?;
    c.edit(e, "Barkod eklendi")
}
const WIDTHS: &[u8] = b"212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232";
pub fn code128(text: &str) -> Sonuc<Vec<usize>> {
    if !text.bytes().all(|c| (b' '..=b'~').contains(&c)) { return hata("Çizgi barkoda yalnızca İngilizce harf, rakam ve işaret yazılabilir. Türkçe harf için karekod seç.") }
    if text.len() > 60 { return hata("Çizgi barkod için metin çok uzun; karekod seç.") }
    let b = text.as_bytes();
    let digits = !b.is_empty() && b.len().is_multiple_of(2) && b.iter().all(u8::is_ascii_digit);
    let mut codes: Vec<usize> = if digits { std::iter::once(105).chain(b.chunks(2).map(|c| ((c[0] - 48) * 10 + c[1] - 48) as usize)).collect() } else { std::iter::once(104).chain(b.iter().map(|c| (c - 32) as usize)).collect() };
    codes.push(codes.iter().enumerate().map(|(i, v)| v * i.max(1)).sum::<usize>() % 103);
    Ok(codes.iter().flat_map(|c| WIDTHS[c * 6..c * 6 + 6].iter().map(|w| (w - 48) as usize)).chain([2, 3, 3, 1, 1, 1, 2]).collect())
}
/// Karekod ve Code 128. Sonuç, verilen alana sığan siyah dikdörtgenlerdir.
pub fn bars(kind: &str, text: &str, a: Alan) -> Sonuc<Vec<Alan>> {
    if kind == "code128" {
        let w = code128(text)?;
        let unit = a.w / (w.iter().sum::<usize>() + 20) as f64;
        let mut x = a.x + 10.0 * unit;
        return Ok(w.iter().enumerate().filter_map(|(i, n)| { let r = Alan { x, y: a.y + a.h * 0.05, w: *n as f64 * unit, h: a.h * 0.9 }; x += r.w; (i % 2 == 0).then_some(r) }).collect())
    }
    if text.len() > 2300 { return hata("Metin karekoda sığmıyor.") }
    let qr = QrCode::encode_segments_advanced(&[QrSegment::make_bytes(text.as_bytes())], QrCodeEcc::Medium, Version::MIN, Version::MAX, None, false).map_err(|_| "Metin karekoda sığmıyor.")?;
    let n = qr.size();
    let unit = a.w.min(a.h) / (n + 8) as f64;
    let (x0, y0) = (a.x + (a.w - unit * n as f64) / 2.0, a.y + (a.h - unit * n as f64) / 2.0);
    let mut out = vec![];
    for r in 0..n {
        let mut c = 0;
        while c < n {
            if !qr.get_module(c, r) { c += 1; continue }
            let from = c;
            while c < n && qr.get_module(c, r) { c += 1 }
            // Satır aralarında ince beyaz çizgi görünmesin diye çok az bindirilir.
            out.push(Alan { x: x0 + from as f64 * unit, y: y0 + r as f64 * unit, w: (c - from) as f64 * unit, h: unit * 1.02 });
        }
    }
    Ok(out)
}
