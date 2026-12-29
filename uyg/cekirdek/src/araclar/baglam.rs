//! Bir aracın çalışırken kullandığı her şey. Dönen boş sonuç, kullanıcının bir pencerede vazgeçtiğini gösterir.
use super::liste::parse_pages;
use crate::belge::{Belge, Boy};
use crate::dosya::{base, ext, free_path, safe_name};
use crate::ileti::{Bayt, Deger, Sonuc, hata, sayi};
use crate::pencere::{Secim, Soru, Tur};
use crate::surec::{Ortam, Surum};
use crate::uygulama::Uygulama;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

pub type Cikti = Sonuc<Option<Value>>;
#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Alan { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }
pub struct Baglam<'a> {
    pub app: &'a Uygulama, pub ort: &'a Arc<Ortam>, maybe: Option<Arc<Belge>>, pub v: Value, at: usize, area: Option<Alan>,
    /// Toplu işlemde pencere açılmaz: dosyalar seçilen klasöre yazılır, imzalı belge değiştirilmez.
    quiet: Option<PathBuf>, pub wrote: AtomicUsize
}
/// JavaScript'in `Number()` çevirisi; sayı değilse boş.
pub fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(), Value::Null => Some(0.0), Value::Bool(b) => Some(*b as u8 as f64),
        Value::String(s) => { let s = s.trim(); if s.is_empty() { Some(0.0) } else if s.bytes().all(|c| matches!(c, b'0'..=b'9' | b'.' | b'-' | b'+' | b'e' | b'E')) { s.parse().ok() } else { None } }
        _ => None
    }.filter(|n: &f64| n.is_finite())
}
pub fn text(v: &Value) -> String { match v { Value::String(s) => s.clone(), Value::Null => String::new(), Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |n| n.to_string()), v => v.to_string() } }
pub fn round(n: f64) -> f64 { (n + 0.5).floor() }
/// Türkçe yazılışla, en çok bir ondalık.
pub fn tr1(n: f64) -> String {
    let t = round(n * 10.0) as i64;
    let whole = (t / 10).to_string();
    let l = whole.len();
    let mut out: String = whole.chars().enumerate().flat_map(|(i, c)| (i > 0 && (l - i).is_multiple_of(3)).then_some('.').into_iter().chain([c])).collect();
    if t % 10 != 0 { out += &format!(",{}", t % 10) }
    out
}
pub fn message(m: impl Into<String>) -> Cikti { Ok(Some(json!({ "message": m.into() }))) }
pub fn report(r: Value) -> Cikti { Ok(Some(json!({ "report": r }))) }
/// Sonuca alan ekler.
pub fn plus(r: Value, more: Value) -> Value { let (Value::Object(mut a), Value::Object(b)) = (r, more) else { return Value::Null }; a.extend(b); Value::Object(a) }

impl<'a> Baglam<'a> {
    pub fn new(app: &'a Uygulama, doc: Option<Arc<Belge>>, call: &Value) -> Sonuc<Baglam<'a>> {
        let area = match call.get("rect") { None | Some(Value::Null) => None, Some(r) => Some(Alan::deserialize(r).map_err(|_| "Geçersiz işlem.")?) };
        Ok(Baglam { app, ort: &app.ort, maybe: doc, v: call.get("values").cloned().unwrap_or(json!({})), at: call["page"].as_f64().unwrap_or(0.0).max(0.0) as usize, area, quiet: None, wrote: AtomicUsize::new(0) })
    }
    pub fn quiet(app: &'a Uygulama, doc: Arc<Belge>, values: Value, target: &Path) -> Baglam<'a> { Baglam { app, ort: &app.ort, maybe: Some(doc), v: values, at: 0, area: None, quiet: Some(target.into()), wrote: AtomicUsize::new(0) } }
    pub fn str(&self, k: &str) -> String { text(&self.v[k]) }
    pub fn num(&self, k: &str) -> Sonuc<f64> { self.v.get(k).and_then(number).ok_or_else(|| "Sayı bekleniyor.".into()) }
    /// Sayı değilse 0.
    pub fn some(&self, k: &str) -> Value { sayi(self.v.get(k).and_then(number).unwrap_or(0.0)) }
    pub fn on(&self, k: &str) -> bool { self.v[k] == true }
    pub fn files(&self) -> Vec<PathBuf> { self.v["files"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(PathBuf::from)).collect() }
    pub fn file(&self) -> Sonuc<PathBuf> { self.files().into_iter().next().ok_or_else(|| "Bir dosya seç.".into()) }
    pub fn color(&self) -> Sonuc<Value> {
        let s = self.str("color");
        let h = s.strip_prefix('#').filter(|h| h.len() == 6 && h.is_ascii()).and_then(|h| u32::from_str_radix(h, 16).ok()).ok_or("Renk anlaşılamadı.")?;
        Ok(json!([h >> 16, h >> 8 & 255, h & 255]))
    }
    pub fn doc(&self) -> Sonuc<&Arc<Belge>> { self.maybe.as_ref().ok_or_else(|| "Önce bir belge aç.".into()) }
    pub fn sizes(&self) -> Sonuc<Vec<Boy>> { Ok(self.doc()?.pages()) }
    pub fn page(&self) -> Sonuc<usize> { Ok(self.at.min(self.doc()?.page_count().saturating_sub(1))) }
    pub fn rect(&self) -> Sonuc<Alan> { self.area.ok_or_else(|| "Sayfada bir alan çizmen gerekiyor.".into()) }
    pub fn pages(&self) -> Sonuc<Vec<usize>> { Ok(parse_pages(&self.str("pages"), self.doc()?.page_count())?) }
    /// Belgenin uzantısız adı.
    pub fn base(&self) -> Sonuc<String> { let n = self.doc()?.name(); Ok(if ext(&n) == "pdf" { n[..n.len() - 4].into() } else { n }) }

    /// İmzalı belgede içerik değiştirmek imzayı bozar; önce sorulur.
    pub fn allowed(&self) -> Sonuc<bool> {
        if self.doc()?.signed() == 0 { return Ok(true) }
        if self.quiet.is_some() { return hata("Belge imzalı; imza bozulmasın diye değiştirilmedi.") }
        Ok(self.app.may_break_signature())
    }
    /// Toplu işlemde sorulmaz; kullanıcı işi baştan onaylamıştır.
    pub fn confirm(&self, message: String, detail: String, action: &str) -> bool {
        self.quiet.is_some() || self.ort.pencere.ask(&Soru { kind: Tur::Soru, message, detail, buttons: &[action, "Vazgeç"], default: 0, cancel: 1 }) == 0
    }
    pub fn edit(&self, e: impl Into<Deger>, message: impl Into<String>) -> Cikti { self.change(e.into(), message.into(), false) }
    /// `full`: silinen içerik ara sürümlerde de kalmaz.
    pub fn change(&self, e: Deger, message: String, full: bool) -> Cikti {
        if !self.allowed()? { return Ok(None) }
        Ok(Some(json!({ "state": self.doc()?.edit(e, full)?, "message": message })))
    }
    pub fn replace(&self, message: &str, make: impl FnOnce() -> Sonuc<Bayt>) -> Cikti {
        if !self.allowed()? { return Ok(None) }
        let d = self.doc()?;
        Ok(Some(json!({ "state": d.replace(|| Ok(Surum { bytes: make()?, password: d.version().password }))?, "message": message })))
    }
    /// Şifresiz baytlar gerektiren işler için.
    pub fn plain(&self) -> Sonuc<Bayt> { let d = self.doc()?; if d.encrypted() { hata("Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.") } else { Ok(d.version().bytes) } }
    pub fn work(&self, op: &str, args: Deger) -> Sonuc<Deger> { self.ort.work(op, args) }

    pub fn open(&self, name: &str, bytes: Bayt) -> Sonuc<Value> {
        if self.quiet.is_some() { return hata("Bu araç toplu işlemde kullanılamaz.") }
        let r = self.app.open_bytes(&safe_name(name), None, bytes, "")?;
        if r["status"] == "error" { return hata(r["message"].as_str().unwrap_or("")) }
        Ok(json!({ "open": [r] }))
    }
    pub fn folder(&self, title: &str) -> Option<PathBuf> { self.ort.pencere.pick(&Secim { title, folder: true, ..Default::default() }).into_iter().next() }
    pub fn save_as(&self, name: &str, label: &str, e: &str) -> Sonuc<Option<PathBuf>> {
        if let Some(t) = &self.quiet {
            self.wrote.fetch_add(1, Ordering::Relaxed);
            let name = safe_name(name);
            return Ok(Some(free_path(t, &if ext(&name) == e { name } else { format!("{name}.{e}") })))
        }
        let Some(p) = self.ort.pencere.save(&safe_name(name), Some((label, e))) else { return Ok(None) };
        let p = if p.extension().is_some() { p } else { p.with_file_name(format!("{}.{e}", base(&p))) };
        if self.app.taken(&p, None) { return hata("Bu dosya bir sekmede açık. Farklı bir ad seç.") }
        Ok(Some(p))
    }
    /// Birleştirilecek dosya: PDF olduğu gibi, diğerleri resim olarak.
    pub fn source(&self, p: &Path) -> Sonuc<Deger> { Ok(crate::nesne!{ "name": base(p), "bytes": if ext(&base(p)) == "pdf" { read(p)? } else { self.paged(p)? } }) }
    /// Çok sayfalı TIFF bütün sayfalarıyla PDF olur; öteki resimler olduğu gibi kalır.
    fn paged(&self, p: &Path) -> Sonuc<Bayt> {
        let (mut l, lost) = pictures(self.ort, read(p)?)?;
        if lost > 0 { return hata(format!("{lost} sayfası okunamadı.")) }
        if l.len() == 1 { Ok(l.remove(0)) } else { self.work("imagesToPdf", crate::dizi![l.into_iter().map(Deger::from).collect::<Vec<_>>(), "fit"])?.bytes() }
    }
    /// Resmi PNG ya da JPEG olarak verir; diğer türler çözülüp PNG olur. Çok sayfalı TIFF'in ilk sayfası alınır.
    pub fn image(&self, p: &Path) -> Sonuc<Bayt> { picture(self.ort, read(p)?) }
}
pub fn read(p: &Path) -> Sonuc<Bayt> { Ok(Arc::new(std::fs::read(p)?)) }
/// TIFF sayfalarının dosyadaki yeri; küçük önizlemeler sayılmaz.
fn tiff_pages(b: &[u8]) -> Vec<u64> {
    let num = |at: u64, n: u64| -> Option<u64> { let s = b.get(at as usize..at.checked_add(n)? as usize)?; let f = |v: u64, x: &u8| v << 8 | *x as u64; Some(if b[0] == b'I' { s.iter().rev().fold(0, f) } else { s.iter().fold(0, f) }) };
    // Büyük TIFF'te (43) sayılar daha geniştir.
    let (first, count, entry, link) = match (b.get(..2), num(2, 2)) { (Some(b"II" | b"MM"), Some(42)) => (4, 2, 12, 4), (Some(b"II" | b"MM"), Some(43)) => (8, 8, 20, 8), _ => return vec![] };
    let (mut out, mut seen, mut at) = (vec![], std::collections::HashSet::new(), num(first, link));
    while let Some(p) = at.filter(|p| *p > 0 && seen.insert(*p)) {
        let Some(n) = num(p, count).filter(|n| *n < 1 << 16) else { break };
        let small = (0..n).map(|k| p + count + k * entry).any(|e| num(e, 2) == Some(254) && num(e + entry - link, 4).is_some_and(|v| v & 1 == 1));
        if !small { out.push(p) }
        at = num(p + count + n * entry, link);
    }
    out
}
/// Dosyadaki bütün resimler ve okunamayan sayfa sayısı. TIFF birden çok sayfa taşıyabilir.
pub fn pictures(o: &Ortam, b: Bayt) -> Sonuc<(Vec<Bayt>, usize)> {
    let pages = tiff_pages(&b);
    if pages.len() < 2 { return Ok((vec![picture(o, b)?], 0)) }
    // Başlık sırayla her sayfayı ilk sayfa olarak gösterir.
    let (at, n) = if b[2] == 43 || b[3] == 43 { (8, 8) } else { (4, 4) };
    if pages.len() > 5000 { return hata("Bu resimde çok fazla sayfa var.") }
    let mut held = b.clone();
    let list: Vec<Bayt> = pages.iter().filter_map(|p| {
        // Dosya her sayfada yeniden kopyalanmaz; yalnızca ilk sefer.
        let v = Arc::make_mut(&mut held);
        let to = if b[0] == b'I' { p.to_le_bytes()[..n].to_vec() } else { p.to_be_bytes()[8 - n..].to_vec() };
        v[at..at + n].copy_from_slice(&to);
        picture(o, held.clone()).ok()
    }).collect();
    if list.is_empty() { return hata("Resim okunamadı.") }
    let lost = pages.len() - list.len();
    Ok((list, lost))
}
/// Fotoğraf yan mı duruyor? O zaman eni ile boyu yer değiştirir.
pub fn sideways(b: &[u8]) -> bool {
    use image::{ImageDecoder, ImageReader, metadata::Orientation as O};
    ImageReader::new(std::io::Cursor::new(b)).with_guessed_format().ok().and_then(|r| r.into_decoder().ok()).and_then(|mut d| d.orientation().ok()).is_some_and(|o| matches!(o, O::Rotate90 | O::Rotate270 | O::Rotate90FlipH | O::Rotate270FlipH))
}
fn heic(b: &[u8]) -> bool { b.get(4..8) == Some(b"ftyp") && b.get(8..12).is_some_and(|k| [b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"].iter().any(|x| *x == k)) }
pub fn picture(o: &Ortam, b: Bayt) -> Sonuc<Bayt> {
    use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, metadata::Orientation};
    let go = || -> Option<Option<Vec<u8>>> {
        let r = ImageReader::new(std::io::Cursor::new(&b[..])).with_guessed_format().ok()?;
        let kind = r.format();
        // Yan çekilmiş JPEG yeniden sıkıştırılmaz; motor onu sayfaya çevirerek koyar.
        if kind == Some(ImageFormat::Jpeg) { return Some(None) }
        let mut d = r.into_decoder().ok()?;
        let turn = d.orientation().unwrap_or(Orientation::NoTransforms);
        if kind == Some(ImageFormat::Png) && turn == Orientation::NoTransforms { return Some(None) }
        let mut m = DynamicImage::from_decoder(d).ok()?;
        m.apply_orientation(turn);
        png(m.width() as usize, m.height() as usize, &m.into_rgba8()).ok().map(Some)
    };
    match go() {
        Some(None) => Ok(b),
        Some(Some(p)) => Ok(Arc::new(p)),
        // Başlığı okunamayan resmi motor yine de açabilir.
        None if b.starts_with(b"\xff\xd8") || b.starts_with(b"\x89PNG") => Ok(b),
        None => o.pencere.decode(&b).map(Arc::new).ok_or_else(|| if heic(&b) { "HEIC resmi desteklenmiyor. Resmi JPEG olarak kaydedip yeniden dene." } else { "Resim okunamadı." }.into())
    }
}
pub fn png(w: usize, h: usize, rgba: &[u8]) -> Sonuc<Vec<u8>> {
    let mut out = vec![];
    let mut e = png::Encoder::new(&mut out, w as u32, h as u32);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.write_header().and_then(|mut w| w.write_image_data(rgba)).map_err(|_| "Görüntü hazırlanamadı.")?;
    Ok(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    /// Sayfaları birer girişlik TIFF; `true` olan sayfa küçük önizlemedir.
    fn tiff(pages: &[bool], little: bool, big: bool) -> Vec<u8> {
        let mut b = if little { b"II".to_vec() } else { b"MM".to_vec() };
        let put = |b: &mut Vec<u8>, v: u64, n: usize| if little { b.extend(&v.to_le_bytes()[..n]) } else { b.extend(&v.to_be_bytes()[8 - n..]) };
        let w = if big { 8 } else { 4 };
        put(&mut b, if big { 43 } else { 42 }, 2);
        if big { put(&mut b, 8, 2); put(&mut b, 0, 2) }
        for (i, small) in pages.iter().enumerate() {
            let here = (b.len() + w) as u64;
            put(&mut b, here, w);
            put(&mut b, 1, if big { 8 } else { 2 }); put(&mut b, 254, 2); put(&mut b, 4, 2); put(&mut b, 1, w); put(&mut b, *small as u64, 4);
            if big { put(&mut b, 0, 4) }
            if i + 1 == pages.len() { put(&mut b, 0, w) }
        }
        b
    }
    #[test]
    fn every_tiff_page_is_found() {
        for little in [true, false] { for big in [true, false] {
            let l = tiff_pages(&tiff(&[false, true, false, false], little, big));
            assert_eq!(l.len(), 3, "{little} {big}");
            assert_eq!(l[0], if big { 16 } else { 8 });
        } }
        // Kendine dönen zincir sonsuza gitmez; yarım kalmış sayfa da sayılır ki alınmadığı söylenebilsin.
        let mut b = tiff(&[false, false], true, false);
        let n = b.len();
        b[n - 4..].copy_from_slice(&8u32.to_le_bytes());
        assert_eq!((tiff_pages(&b).len(), tiff_pages(&b[..12]).len(), tiff_pages(b"\x89PNG").len(), tiff_pages(b"II").len()), (2, 1, 0, 0));
    }
    #[test]
    fn heic_is_known_by_its_header() {
        assert!(heic(b"\0\0\0\x18ftypheic\0\0\0\0") && heic(b"\0\0\0\x18ftypmif1"));
        assert!(!heic(b"\0\0\0\x18ftypavif") && !heic(b"\0\0"));
    }
    #[test]
    fn numbers_read_like_the_interface() {
        assert_eq!((number(&json!(" 12.5 ")), number(&json!("")), number(&json!("1,5")), number(&json!("abc"))), (Some(12.5), Some(0.0), None, None));
        assert_eq!((tr1(1234.56), tr1(0.25), tr1(3.0), text(&json!(2.0)), text(&json!(1.5))), ("1.234,6".into(), "0,3".into(), "3".into(), "2".into(), "1.5".into()));
    }
}
