//! Sayfa, içerik, koruma ve dosya araçları.
use super::baglam::{Alan, Baglam, Cikti, message, picture, pictures, plus, read, round, sideways, tr1};
use super::liste::find;
use crate::belge::Boy;
use crate::dosya::{base, free_path, write_atomic};
use crate::ileti::{Bayt, Deger, Sonuc, hata, sayi};
use crate::pencere::Pano;
use crate::surec::Surum;
use crate::{dizi, nesne};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

pub const MM: f64 = 72.0 / 25.4;
#[allow(dead_code)]
pub fn name(id: &str) -> &'static str { find(id).map_or("", |t| &t.name) }
fn size(n: usize) -> String { if n < 1 << 20 { format!("{} KB", round(n as f64 / 1024.0).max(1.0)) } else { format!("{} MB", tr1(n as f64 / 1048576.0)) } }
fn today() -> String { chrono::Local::now().format("%d.%m.%Y").to_string() }

/// Her sayfa için katman hazırlar; aynı görünen sayfalar tek katmanı paylaşır.
pub fn decorate(c: &Baglam, tag: &str, pages: &[usize], under: bool, items: impl Fn(Boy, usize) -> Sonuc<Vec<Deger>>) -> Sonuc<Deger> {
    let (mut sheets, mut seen, mut map) = (vec![], HashMap::new(), vec![]);
    let sizes = c.sizes()?;
    for (order, &page) in pages.iter().enumerate() {
        let s = sizes[page];
        let sheet = nesne!{ "w": s.width, "h": s.height, "items": items(s, order)? };
        let source = *seen.entry(sheet.v.to_string()).or_insert_with(|| { sheets.push(sheet); sheets.len() - 1 });
        map.push(json!({ "page": page, "source": source }));
    }
    Ok(nesne!{ "type": "overlay", "tag": tag, "under": under, "pages": Value::Array(map), "pdf": c.work("overlay", dizi![sheets])? })
}
fn corner(place: &str, p: Boy, margin: f64, text: f64) -> Value {
    let (x, align) = match place.as_bytes().get(1) { Some(b'l') => (margin, "left"), Some(b'r') => (p.width - margin, "right"), _ => (p.width / 2.0, "center") };
    json!({ "align": align, "x": x, "y": if place.starts_with('t') { margin + text * 0.75 } else { p.height - margin } })
}
fn inside(r: Alan, w: f64, h: f64) -> Alan { let s = (r.w / w).min(r.h / h); Alan { x: r.x + (r.w - w * s) / 2.0, y: r.y + (r.h - h * s) / 2.0, w: w * s, h: h * s } }
pub fn pixels(b: &[u8]) -> Sonuc<(f64, f64)> {
    let u16 = |i: usize| b.get(i..i + 2).map_or(0, |s| u16::from_be_bytes([s[0], s[1]]) as usize);
    if b.first() == Some(&0x89) && b.len() > 24 { return Ok(((u16(16) << 16 | u16(18)) as f64, (u16(20) << 16 | u16(22)) as f64)) }
    let mut i = 2;
    while i + 9 < b.len() {
        if b[i] != 0xff { i += 1; continue }
        let k = b[i + 1];
        if (0xc0..=0xcf).contains(&k) && ![0xc4, 0xc8, 0xcc].contains(&k) { let (w, h) = (u16(i + 7) as f64, u16(i + 5) as f64); return Ok(if sideways(b) { (h, w) } else { (w, h) }) }
        i += match k { 0xff => 1, 1 | 0xd0..=0xd9 => 2, _ => 2 + u16(i + 2) };
    }
    hata("Resim okunamadı.")
}
fn one(c: &Baglam) -> Sonuc<Bayt> { let f = c.files(); c.image(f.first().ok_or("Bir resim seç.")?) }
fn unescape(s: &str) -> Option<String> {
    let mut out = vec![];
    let mut b = s.bytes();
    while let Some(x) = b.next() {
        if x != b'%' { out.push(x); continue }
        let h = [b.next()?, b.next()?];
        let v = u8::from_str_radix(std::str::from_utf8(&h).ok()?, 16).ok()?;
        // Adresin yapısını taşıyan işaretler çözülmez.
        if b";/?:@&=+$,#".contains(&v) { out.extend([b'%', h[0], h[1]]) } else { out.push(v) }
    }
    String::from_utf8(out).ok()
}
fn encode_uri(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b";,/?:@&=+$-_.!~*'()#".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
pub fn encode_part(s: &str) -> String { s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }

pub fn run(id: &str, c: &Baglam) -> Option<Cikti> { Some(match id {
    "blank" => blank(c), "extract" => extract(c), "split" => split(c), "merge" => merge(c), "cropRect" => crop_rect(c), "cropMargins" => crop_margins(c), "nup" => nup(c),
    "headfoot" => headfoot(c), "bates" => bates(c), "watermark" => watermark(c), "background" => background(c), "image" => image(c), "link" => link(c), "autoLinks" => auto_links(c),
    "removeDecor" => (|| c.edit(json!({ "type": "removeOverlay", "tag": c.str("what"), "pages": c.pages()? }), "Kaldırıldı"))(),
    "unlink" => (|| c.edit(json!({ "type": "unlink", "pages": c.pages()? }), "Bağlantılar kaldırıldı"))(),
    "protect" => protect(c), "unprotect" => unprotect(c), "redactText" => redact_text(c), "shrink" => shrink(c), "imagesToPdf" => images_to_pdf(c), "clipboard" => clipboard(c),
    "redactRect" => (|| {
        let r = redact(c, vec![json!({ "page": c.page()?, "rect": c.rect()? })], &[])?;
        Ok(r.map(|(state, _, left)| json!({ "state": state, "message": format!("Alan kalıcı olarak karartıldı{}", match left { Kalan::Yok => "", Kalan::Parola => ". Belge parolalı olduğu için alandaki form değeri dosyada kaldı; önce parolayı kaldırıp yeniden karart", Kalan::Var => ". Alandaki form değeri silinemedi, dosyada kalmış olabilir" }) })))
    })(),
    "sanitize" => c.replace("Gizli bilgiler temizlendi", || c.work("sanitize", dizi![c.plain()?, c.v.clone()])?.bytes()),
    "meta" => c.edit(json!({ "type": "meta", "values": { "Title": c.str("Title"), "Author": c.str("Author"), "Subject": c.str("Subject"), "Keywords": c.str("Keywords") } }), "Belge bilgileri değişti"),
    "flatten" => (|| c.edit(json!({ "type": "flatten", "pages": c.pages()? }), "Sayfalar düzleştirildi"))(),
    _ => return None
}) }
fn blank(c: &Baglam) -> Cikti {
    let (sizes, page) = (c.sizes()?, c.page()?);
    let (w, h) = match &c.str("size")[..] { "a4" => (595.28, 841.89), "a4y" => (841.89, 595.28), "a3" => (841.89, 1190.55), "letter" => (612.0, 792.0), _ => (sizes[page].width, sizes[page].height) };
    let at = match &c.str("where")[..] { "before" => page, "end" => sizes.len(), _ => page + 1 };
    c.edit(json!({ "type": "many", "edits": vec![json!({ "type": "blank", "at": at, "w": w, "h": h }); c.num("count")?.clamp(1.0, 500.0) as usize] }), "Boş sayfa eklendi")
}
fn extract(c: &Baglam) -> Cikti {
    let (pages, v) = (c.pages()?, c.doc()?.version());
    if c.on("remove") && pages.len() == c.doc()?.page_count() { return hata("Belgede en az bir sayfa kalmalı. Silme seçeneğini kapat.") }
    let out = c.work("split", dizi![v.bytes, v.password, json!([pages])])?.at(0).bytes()?;
    let state = if c.on("remove") { c.edit(json!({ "type": "delete", "pages": pages }), "")? } else { None };
    Ok(Some(plus(plus(c.open(&format!("{}-ayrilan.pdf", c.base()?), out)?, state.unwrap_or(json!({}))), json!({ "message": format!("{} sayfa ayrıldı", pages.len()) }))))
}
fn split(c: &Baglam) -> Cikti {
    let (n, v, by) = (c.doc()?.page_count(), c.doc()?.version(), c.str("by"));
    let (mut starts, mut blank): (Vec<usize>, Vec<usize>) = (vec![], vec![]);
    match &by[..] {
        "count" => starts = (0..n).step_by(c.num("count")?.max(1.0) as usize).collect(),
        "outline" => {
            starts = c.doc()?.info()["outline"].as_array().into_iter().flatten().filter_map(|o| Some(o["page"].as_u64()? as usize)).chain([0]).collect();
            starts.sort();
            starts.dedup();
            if starts.len() < 2 { return hata("Bu belgede bölmeye yarayacak ana yer imi yok.") }
        }
        "blank" => {
            blank = c.work("blankPages", dizi![v.bytes.clone(), &v.password[..], false])?.to()?;
            starts = (0..n).filter(|i| !blank.contains(i) && (*i == 0 || blank.contains(&(i - 1)))).collect();
            if starts.len() < 2 { return hata("Belgeyi bölecek boş ayırıcı sayfa bulunamadı.") }
        }
        _ => {}
    }
    let Some(dir) = c.folder("Parçaların kaydedileceği klasörü seç") else { return Ok(None) };
    let parts = if by == "size" { c.work("splitBySize", dizi![v.bytes, v.password, sayi(c.num("mb")? * 1048576.0)])? } else {
        let lists: Vec<Vec<usize>> = starts.iter().enumerate().map(|(i, s)| (*s..*starts.get(i + 1).unwrap_or(&n)).filter(|p| !blank.contains(p)).collect()).collect();
        c.work("split", dizi![v.bytes, v.password, json!(lists)])?
    }.list();
    let digits = parts.len().to_string().len();
    for (i, b) in parts.iter().enumerate() { write_atomic(&free_path(&dir, &format!("{}-{:0digits$}.pdf", c.base()?, i + 1)), &*b.bytes()?)? }
    message(format!("{} dosyaya bölündü", parts.len()))
}
fn merge(c: &Baglam) -> Cikti {
    let list = c.files();
    if list.is_empty() { return hata("Birleştirilecek dosyaları seç.") }
    let files = list.iter().map(|f| c.source(f)).collect::<Sonuc<Vec<_>>>()?;
    Ok(Some(plus(c.open("birlesik.pdf", c.work("merge", dizi![files, c.on("marks")])?.bytes()?)?, json!({ "message": format!("{} dosya birleştirildi", list.len()) }))))
}
fn crop_rect(c: &Baglam) -> Cikti { c.edit(json!({ "type": "crop", "rect": c.rect()?, "pages": if c.str("which") == "all" { (0..c.doc()?.page_count()).collect() } else { vec![c.page()?] } }), "Sayfa kırpıldı") }
fn crop_margins(c: &Baglam) -> Cikti {
    if c.on("reset") { return c.edit(json!({ "type": "crop", "pages": c.pages()? }), "Kırpma kaldırıldı") }
    let m = |k| Ok::<_, crate::ileti::Hata>(c.num(k)? * MM);
    c.edit(json!({ "type": "crop", "pages": c.pages()?, "margins": { "left": m("left")?, "top": m("top")?, "right": m("right")?, "bottom": m("bottom")? } }), "Sayfalar kırpıldı")
}
fn nup(c: &Baglam) -> Cikti {
    let g = c.str("grid");
    let (x, y) = g.split_once('x').and_then(|(a, b)| Some((a.parse::<usize>().ok()?, b.parse::<usize>().ok()?))).ok_or("Geçersiz işlem.")?;
    let (first, v) = (c.sizes()?[0], c.doc()?.version());
    let (x, y) = if x != y && first.width > first.height { (y, x) } else { (x, y) };
    Ok(Some(c.open(&format!("{}-yaprak.pdf", c.base()?), c.work("nup", dizi![v.bytes, v.password, x, y])?.bytes()?)?))
}
fn headfoot(c: &Baglam) -> Cikti {
    let (s, pages, start, margin, color) = (c.num("size")?, c.pages()?, c.num("start")?, c.num("margin")? * MM, c.color()?);
    let text = c.str("text").replace("{toplam}", &(pages.len() as f64 + start - 1.0).to_string()).replace("{tarih}", &today()).replace("{dosya}", &c.base()?);
    let e = decorate(c, "headfoot", &pages, false, |p, i| Ok(vec![plus(corner(&c.str("place"), p, margin, s), json!({ "kind": "text", "size": s, "color": color, "text": text.replace("{sayfa}", &(start + i as f64).to_string()) })).into()]))?;
    c.edit(e, "Üstbilgi/altbilgi eklendi")
}
fn bates(c: &Baglam) -> Cikti {
    let (s, start, digits) = (c.num("size")?, c.num("start")?, c.num("digits")?.max(0.0) as usize);
    let e = decorate(c, "bates", &c.pages()?, false, |p, i| Ok(vec![plus(corner(&c.str("place"), p, 8.0 * MM, s), json!({ "kind": "text", "size": s, "text": format!("{}{:0>digits$}{}", c.str("prefix"), (start + i as f64).to_string(), c.str("suffix")) })).into()]))?;
    c.edit(e, "Numaralar eklendi")
}
fn watermark(c: &Baglam) -> Cikti {
    let (opacity, angle, share, text) = (c.num("opacity")? / 100.0, c.num("angle")?, c.num("scale")? / 100.0, c.str("text"));
    let picture = if c.str("kind") == "image" { let b = one(c)?; let px = pixels(&b)?; Some((b, px)) } else { None };
    if picture.is_none() && text.trim().is_empty() { return hata("Filigran yazısını yaz.") }
    let color = if picture.is_none() { c.color()? } else { Value::Null };
    let e = decorate(c, "watermark", &c.pages()?, c.on("under"), |p, _| {
        let w = p.width * share;
        if let Some((b, (pw, ph))) = &picture { let h = w * ph / pw; return Ok(vec![nesne!{ "kind": "image", "bytes": b.clone(), "opacity": opacity, "turn": angle, "rect": json!({ "x": (p.width - w) / 2.0, "y": (p.height - h) / 2.0, "w": w, "h": h }) }]) }
        let size = (w / (text.chars().count() as f64 * 0.62).max(1.0)).min(200.0);
        let a = angle.to_radians();
        Ok(vec![json!({ "kind": "text", "text": text, "size": size, "bold": true, "color": color, "opacity": opacity, "angle": angle, "align": "center", "x": p.width / 2.0 + a.sin() * size * 0.35, "y": p.height / 2.0 + a.cos() * size * 0.35 }).into()])
    })?;
    c.edit(e, if c.on("under") { "Filigran yazının altına eklendi. Taranmış ya da zemini dolu sayfalarda görünmez; orada üste koy" } else { "Filigran eklendi" })
}
fn background(c: &Baglam) -> Cikti {
    let picture = if c.str("kind") == "image" { Some(one(c)?) } else { None };
    let color = if picture.is_none() { c.color()? } else { Value::Null };
    let e = decorate(c, "background", &c.pages()?, true, |p, _| {
        let rect = json!({ "x": 0, "y": 0, "w": p.width, "h": p.height });
        Ok(vec![match &picture { Some(b) => nesne!{ "kind": "image", "bytes": b.clone(), "rect": rect }, None => json!({ "kind": "box", "rect": rect, "color": color }).into() }])
    })?;
    c.edit(e, "Arka plan eklendi. Taranmış ya da zemini dolu sayfalarda görünmez")
}
fn image(c: &Baglam) -> Cikti {
    let (b, rect) = (one(c)?, c.rect()?);
    let (w, h) = pixels(&b)?;
    let e = decorate(c, "image", &[c.page()?], false, |_, _| Ok(vec![nesne!{ "kind": "image", "bytes": b.clone(), "rect": json!(inside(rect, w, h)) }]))?;
    c.edit(e, "Resim eklendi")
}
fn link(c: &Baglam) -> Cikti {
    let add = |k: &str, v: Value| c.edit(json!({ "type": "links", "items": [plus(json!({ "page": c.page()?, "rect": c.rect()? }), json!({ k: v }))] }), "Bağlantı eklendi");
    if c.str("kind") == "page" {
        let (t, n) = (c.num("target")? - 1.0, c.doc()?.page_count());
        if t < 0.0 || t >= n as f64 || t.fract() != 0.0 { return hata(format!("Belgede {n} sayfa var.")) }
        return add("target", json!(t as usize))
    }
    let is = |re: &str, s: &str| regex::Regex::new(re).unwrap().is_match(s);
    let mut uri = c.str("uri").trim().to_string();
    if is(r"^[^\s:/]+\.[^\s:/]+", &uri) && !is(r"^[A-Za-z0-9_]+:", &uri) { uri = format!("https://{uri}") }
    if !is(r"(?i)^(https?://[^\s/]+|mailto:\S+@\S+)", &uri) { return hata("Adres https:// ya da mailto: ile başlamalı.") }
    add("uri", json!(encode_uri(&unescape(&uri).ok_or("Adres anlaşılamadı.")?)))
}
fn auto_links(c: &Baglam) -> Cikti {
    let d = c.doc()?;
    let mut items = vec![];
    for i in (0..d.page_count()).step_by(25) { items.extend(d.motor.get::<Vec<Value>>("webLinks", dizi![i, 25usize])?) }
    if items.is_empty() { return message("Metinde yeni bir internet adresi bulunamadı") }
    let n = items.len();
    c.edit(json!({ "type": "links", "items": items }), format!("{n} bağlantı eklendi"))
}
fn protect(c: &Baglam) -> Cikti {
    let (user, owner, d) = (c.str("user"), c.str("owner"), c.doc()?);
    if owner.is_empty() { return hata("Yetki parolası yaz.") }
    if user == owner { return hata("İki parola farklı olmalı; aynı olursa izin kısıtlaması işe yaramaz.") }
    // Standart, parolanın yalnızca ilk 127 baytını kullanır; uzunu başka programlarda açılmaz.
    if user.len().max(owner.len()) > 127 { return hata("Parola çok uzun. En çok 127 karakter yazabilirsin; Türkçe harfler iki karakter sayılır.") }
    if d.encrypted() && !d.motor.get::<bool>("isOwner", dizi![])? { return hata("Bu belgeyi açan parola yetki vermiyor. Önce “Parolayı kaldır” aracında yetki parolasını yaz.") }
    if !c.allowed()? { return Ok(None) }
    // PDF izin bitleri: yazdırma 3 ve 12, değiştirme 4 ve 11, kopyalama 5, not ve form 6 ve 9, erişilebilirlik 10.
    let allowed = [("print", 4 | 2048), ("change", 8 | 1024), ("copy", 16), ("note", 32 | 256)].iter().fold(0xfffff0c0u32 as i32 | 512, |n, (k, b)| if c.on(k) { n | b } else { n });
    let state = d.replace(|| Ok(Surum { bytes: d.motor.ask("protect", dizi![&user[..], &owner[..], json!(allowed)])?.bytes()?, password: if user.is_empty() { owner.clone() } else { user.clone() } }))?;
    Ok(Some(json!({ "state": state, "message": "Koruma eklendi. Kaydedince geçerli olur" })))
}
fn unprotect(c: &Baglam) -> Cikti {
    let d = c.doc()?;
    if !d.encrypted() { return message("Bu belgede parola yok") }
    let v = d.version();
    let owner = c.str("owner");
    let state = d.replace(|| {
        d.motor.ask("open", dizi![v.bytes, if owner.is_empty() { v.password } else { owner }])?;
        if !d.motor.get::<bool>("isOwner", dizi![])? { d.motor.kill(); return hata("Bu parola yetki vermiyor. Yetki parolasını yaz.") }
        Ok(Surum { bytes: d.motor.ask("protect", dizi!["", "", 0usize])?.bytes()?, password: String::new() })
    })?;
    Ok(Some(json!({ "state": state, "message": "Parola kaldırıldı. Kaydedince geçerli olur" })))
}
#[derive(Clone, Copy)]
enum Kalan { Yok, Var, Parola }
/// Karartır ve yazının sayfa dışındaki kopyalarını da siler. Yeni durum, gizli yerlerden silinen olup olmadığı ve silinemeyen kopya döner; hiçbir şey değişmediyse durum boştur.
fn redact(c: &Baglam, items: Vec<Value>, words: &[String]) -> Sonuc<Option<(Option<Value>, bool, Kalan)>> {
    let (d, some) = (c.doc()?, !items.is_empty());
    if some && !c.allowed()? { return Ok(None) }
    let v = d.version();
    let (mut done, mut left) = (false, Kalan::Yok);
    let mut make = || -> Sonuc<Surum> {
        let v = d.version();
        let r = c.work("redact", dizi![v.bytes, &v.password[..], json!(items), json!(words)])?;
        done = r.v["done"] == true;
        left = if r.v["left"] != true { Kalan::Yok } else if r.v["locked"] == true { Kalan::Parola } else { Kalan::Var };
        Ok(Surum { bytes: r.get("bytes").bytes()?, password: v.password })
    };
    let state = if some { Some(d.replace(make)?) } else { let s = make()?; if s.bytes == v.bytes { None } else if !c.allowed()? { return Ok(None) } else { Some(d.replace(|| Ok(s))?) } };
    Ok(Some((state, done, left)))
}
fn redact_text(c: &Baglam) -> Cikti {
    let mut items = vec![];
    for w in c.str("words").split('\n').map(str::trim).filter(|s| !s.is_empty()) {
        for h in c.doc()?.motor.get::<Vec<Value>>("search", dizi![w, json!({ "matchCase": false, "accents": true, "word": false, "near": false }), 1_000_000usize])? {
            for r in Vec::<Alan>::deserialize(&h["rects"]).unwrap_or_default() { items.push(json!({ "page": h["page"], "rect": { "x": r.x - 0.5, "y": r.y - 0.5, "w": r.w + 1.0, "h": r.h + 1.0 } })) }
        }
    }
    let n = items.len();
    let words: Vec<String> = c.str("words").split('\n').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
    if words.is_empty() { return message("Aranan yazı bulunamadı") }
    let Some((state, done, left)) = redact(c, items, &words)? else { return Ok(None) };
    let first = match (n, done) { (0, false) => "Aranan yazı sayfalarda bulunamadı".into(), (0, true) => "Aranan yazı sayfalarda yok; başlık, yer imi gibi gizli yerlerden silindi".into(), (n, true) => format!("{n} yer karartıldı; başlık, yer imi gibi gizli yerlerden de silindi"), _ => format!("{n} yer karartıldı") };
    let rest = match left { Kalan::Yok if n == 0 && !done => return message("Aranan yazı bulunamadı"), Kalan::Yok => "", Kalan::Parola => ". Belge parolalı olduğu için başlık, yer imi ya da form gibi yerlerdeki kopyası dosyada kaldı; önce parolayı kaldırıp yeniden karart", Kalan::Var => ". Form alanı, not ya da ek gibi bir yerde de geçiyor; orada dosyada kaldı" };
    let mut r = json!({ "message": first + rest });
    if let Some(s) = state { r["state"] = s }
    Ok(Some(r))
}
fn shrink(c: &Baglam) -> Cikti {
    let (d, dpi) = (c.doc()?, c.num("level")?);
    let before = d.size();
    if !c.allowed()? { return Ok(None) }
    let state = d.edit(json!({ "type": "shrink", "dpi": dpi, "quality": if dpi > 200.0 { 85 } else if dpi > 100.0 { 75 } else { 60 } }).into(), true)?;
    Ok(Some(if (d.size() as f64) < before as f64 * 0.98 { json!({ "state": state, "message": format!("{} yerine {}", size(before), size(d.size())) }) }
        else { json!({ "state": d.undo()?, "message": "Bu belge zaten küçük; değişiklik yapılmadı" }) }))
}
fn images_to_pdf(c: &Baglam) -> Cikti {
    if c.files().is_empty() { return hata("Resimleri seç.") }
    let (mut l, mut lines) = (Vec::<Deger>::new(), vec![]);
    for f in c.files() {
        let (all, lost) = pictures(c.ort, read(&f)?)?;
        l.extend(all.into_iter().map(Deger::from));
        if lost > 0 { lines.push(json!({ "text": format!("{}: {lost} sayfası okunamadı, alınmadı.", base(&f)), "state": "bad" })) }
    }
    let r = c.open("resimler.pdf", c.work("imagesToPdf", dizi![l, c.str("size")])?.bytes()?)?;
    Ok(Some(if lines.is_empty() { r } else { plus(r, json!({ "report": { "title": "Alınmayan sayfalar", "lines": lines } })) }))
}
fn clipboard(c: &Baglam) -> Cikti {
    let b = match c.ort.pencere.clipboard() {
        Pano::Resim { w, h, rgba } => c.work("imagesToPdf", dizi![dizi![picture(c.ort, Arc::new(super::baglam::png(w, h, &rgba)?))?], "fit"])?,
        Pano::Yazi(t) if !t.trim().is_empty() => { let (b, note) = super::belge_disi::text_pdf(c, t.trim())?; let r = c.open("pano.pdf", b)?; return Ok(Some(if note.is_empty() { r } else { plus(r, json!({ "message": note })) })) }
        _ => return hata("Panoda resim ya da yazı yok.")
    };
    Ok(Some(c.open("pano.pdf", b.bytes()?)?))
}
use serde::Deserialize;
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addresses_are_encoded_once() {
        let f = |s: &str| encode_uri(&unescape(s).unwrap());
        assert_eq!((f("https://a.b/ş c?x=%20%2F&y=1"), f("https://a.b/%C5%9F")), ("https://a.b/%C5%9F%20c?x=%20%252F&y=1".into(), "https://a.b/%C5%9F".into()));
        assert!(unescape("https://a.b/%zz").is_none());
    }
}
