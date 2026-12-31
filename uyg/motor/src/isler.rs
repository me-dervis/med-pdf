//! Belge süreçlerinin dışında yapılan uzun işler. Her iş ayrı bir süreçte çalışır; baytla başlar, baytla biter.
use crate::agac::{self, Agac};
use crate::belge::{Belge, Hedef, Kind, R, YerImi, fail, keep_bookmarks, round};
use crate::duzen::{images, png, take_bitmap};
use crate::katman::{self, Defter};
use crate::pdfium::Api;
use crate::tel::{Bytes, Edit};
use crate::yaz::{Yazi, n};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::Arc;
use unicode_normalization::UnicodeNormalization;

/// Ana sürece giden ara iletiler: ilerleme ve okunan sayfalar.
pub struct Env<'a> { pub m: &'static Api, pub send: &'a dyn Fn(Value, Vec<Arc<Vec<u8>>>) }
impl Env<'_> {
    pub fn progress(&self, text: &str, percent: f64) { (self.send)(json!({ "progress": { "text": text, "percent": percent } }), vec![]) }
    pub fn page(&self, i: usize, at: usize, all: usize) { self.progress(&format!("{}. sayfa", i + 1), 100.0 * at as f64 / all as f64) }
}
#[derive(Deserialize)]
pub struct Source { pub name: String, pub bytes: Bytes, #[serde(default)] pub password: String }
#[derive(Serialize)]
pub struct OutFile { pub name: String, pub bytes: Bytes }
const A4: (f64, f64) = (595.28, 841.89);

pub fn open(m: &'static Api, b: Vec<u8>, password: &str) -> R<Belge> { Belge::open(m, Arc::new(b), password) }
fn is_pdf(b: &[u8]) -> bool { b[..b.len().min(1024)].windows(5).any(|w| w == b"%PDF-") }
pub fn all(d: &Belge) -> Vec<usize> { (0..d.page_count()).collect() }

pub fn images_to_pdf(list: &[Bytes], size: &str) -> R<Vec<u8>> {
    let mut b = Defter::new();
    for i in list {
        let p = katman::embed(&mut b.o, &i.0)?;
        let (w, h, k) = if size == "a4" { let (w, h) = if p.w > p.h { (A4.1, A4.0) } else { A4 }; (w, h, ((w - 56.0) / p.w).min((h - 56.0) / p.h)) }
            // 150 dpi sayılır; çok küçük ya da çok büyük resim kullanışlı bir sayfaya oturtulur.
            else { let s = p.w.max(p.h); let k = (1500.0 / s).min((200.0 / s).max(0.48)); (p.w * k, p.h * k, k) };
        b.page(w, h, format!("/XObject<</I {} 0 R>>", p.id), &format!("q {} 0 0 {} {} {} cm {}/I Do Q", n(p.w * k), n(p.h * k), n((w - p.w * k) / 2.0), n((h - p.h * k) / 2.0), p.turn));
    }
    Ok(b.file())
}
/// Dizilecek yazı; görünmeyen denetim işaretleri atılır.
fn plain(text: &str) -> String { text.nfc().collect::<String>().replace('\t', "    ").chars().filter(|c| *c == '\n' || !c.is_control() && *c != '\u{feff}').collect() }
/// Uygulamanın yazı tipinde bulunmayan harfler.
pub fn unwritable(text: &str) -> String {
    let font = Yazi::new(false);
    let mut out: Vec<char> = plain(text).chars().filter(|c| *c != '\n' && !font.has(*c)).collect();
    out.sort_unstable(); out.dedup();
    out.into_iter().collect()
}
/// Düz yazıyı A4 sayfalara dizer.
pub fn text_to_pdf(text: &str) -> R<Vec<u8>> {
    let (font, mut b) = (Yazi::new(false), Defter::new());
    let t: String = plain(text).chars().map(|c| if c == '\n' || font.has(c) { c } else { '?' }).collect();
    let lines = font.fold(&t, 11.0, A4.0 - 112.0);
    let ops: Vec<String> = lines.chunks(52).map(|l| l.iter().enumerate().filter(|(_, l)| !l.is_empty()).map(|(k, l)| format!("BT /F0 11 Tf 1 0 0 1 56 {} Tm <{}> Tj ET\n", n(A4.1 - 66.0 - k as f64 * 14.0), font.hex(l))).collect()).collect();
    let res = font.embed(&mut b.o)?.map_or(String::new(), |f| format!("/Font<</F0 {f} 0 R>>"));
    for o in &ops { b.page(A4.0, A4.1, res.clone(), o) }
    Ok(b.file())
}
/// Sayfa başka belgeye alınırken PDFium, üst alana bağlı form kutularını boş bırakıyor ya da çöküyor. Üst alandan gelen değerler kutunun kendisine yazılıp bağ koparılır; görünüm, notlar ve bağlantılar olduğu gibi kalır.
pub fn loosen(m: &'static Api, bytes: Vec<u8>, password: &str) -> R<Vec<u8>> {
    let b = open(m, bytes.clone(), password)?;
    let locked = b.encrypted();
    let Ok(mut a) = Agac::load(m, &if locked { b.protect("", "", 0)? } else { bytes.clone() }) else { return Ok(bytes) };
    let mut found = false;
    for p in a.pages() {
        let kids: Vec<_> = a.annots(p).into_iter().filter(|(_, w)| a.name(w, "Subtype") == "Widget" && w.has(b"Parent")).filter_map(|(id, w)| {
            let (mut out, mut up) = (w.clone(), a.dict(w, "Parent"));
            for _ in 0..20 { let Some(d) = up else { break }; for (k, v) in d.iter() { if k != b"Kids" && k != b"Parent" && !out.has(k) { out.set(k.clone(), v.clone()) } } up = a.dict(d, "Parent") }
            out.remove(b"Parent");
            Some((id?, out))
        }).collect();
        for (id, w) in kids { found = true; a.d.set_object(id, w) }
    }
    if found { a.save() } else { Ok(bytes) }
}
fn stem(name: &str) -> &str { match name.rfind('.') { Some(i) if i + 1 < name.len() => &name[..i], _ => name } }
pub fn merge(env: &Env, files: Vec<Source>, marks: bool) -> R<Vec<u8>> {
    let mut out: Option<Belge> = None;
    let (mut items, count) = (vec![], files.len());
    for (i, f) in files.into_iter().enumerate() {
        env.progress(&f.name, 100.0 * i as f64 / count as f64);
        let at = out.as_ref().map_or(0, Belge::page_count);
        let mut own = vec![];
        let put = || -> R<Option<Belge>> {
            let s = open(env.m, if is_pdf(&f.bytes.0) { loosen(env.m, f.bytes.0, "")? } else { images_to_pdf(&[f.bytes], "fit")? }, "")?;
            own = keep_bookmarks(&s.bookmarks(), &|p| Some(at + p));
            match &out { Some(d) => { d.insert_from(at, &s)?; Ok(None) } None => Ok(Some(open(env.m, s.cut(&all(&s))?, "")?)) }
        };
        match put() { Ok(Some(d)) => out = Some(d), Ok(None) => {} Err(e) if e.code == Kind::Password => return fail(format!("{} parolalı. Önce parolasını kaldır.", f.name)), Err(e) => return fail(format!("{}: {}", f.name, e.message)) }
        if marks { items.push(YerImi { title: stem(&f.name).into(), to: Some(Hedef { page: at, view: 1, nums: vec![] }), heading: false, children: own }) } else { items.extend(own) }
    }
    let Some(d) = out else { return fail("Birleştirilecek dosya yok.") };
    d.add_bookmarks(&items)?;
    d.save(false)
}
/// Seçilen sayfalar, onları gösteren yer imleriyle.
fn part(d: &Belge, marks: &[YerImi], pages: &[usize]) -> R<Vec<u8>> { d.cut_with(pages, &keep_bookmarks(marks, &|p| pages.iter().position(|x| *x == p))) }
pub fn split(env: &Env, bytes: Vec<u8>, password: &str, parts: &[Vec<usize>]) -> R<Vec<Bytes>> {
    let d = open(env.m, loosen(env.m, bytes, password)?, password)?;
    let marks = d.bookmarks();
    parts.iter().enumerate().map(|(i, p)| { env.progress(&format!("{}. parça", i + 1), 100.0 * i as f64 / parts.len() as f64); part(&d, &marks, p).map(Bytes) }).collect()
}
/// Dosya boyutuna göre bölme: her parça, sınırı aşmayan en uzun sayfa dizisidir.
pub fn split_by_size(env: &Env, bytes: Vec<u8>, password: &str, limit: usize) -> R<Vec<Bytes>> {
    let d = open(env.m, loosen(env.m, bytes, password)?, password)?;
    let (count, marks, mut out, mut from) = (d.page_count(), d.bookmarks(), vec![], 0);
    while from < count {
        env.page(from, from, count);
        let take = |n: usize| part(&d, &marks, &(from..from + n).collect::<Vec<_>>());
        let (mut good, mut best, mut bad) = (1, take(1)?, count - from + 1);
        while bad - good > 1 { let n = (good * 2).min((good + bad) / 2); let b = take(n)?; if b.len() <= limit { good = n; best = b } else { bad = n } }
        out.push(Bytes(best));
        from += good;
    }
    Ok(out)
}
pub fn nup(d: &Belge, across: usize, down: usize) -> R<Vec<u8>> {
    // PDFium yaprağa yalnızca sayfa içeriğini alır; form değerleri ve notlar önce içeriğe işlenir.
    d.edit(&Edit::Flatten { pages: all(d) })?;
    let p = d.info().pages[0];
    let wide = across as f64 * p.width > down as f64 * p.height;
    if wide { d.nup(A4.1, A4.0, across, down) } else { d.nup(A4.0, A4.1, across, down) }
}
#[derive(Deserialize, Default, Clone, Copy)]
#[serde(default)]
pub struct Sanitize { pub meta: bool, pub scripts: bool, pub files: bool, pub notes: bool, pub links: bool, pub forms: bool }
const NOTES: [&str; 17] = ["Text", "FreeText", "Line", "Square", "Circle", "Polygon", "PolyLine", "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp", "Caret", "Ink", "Popup", "Redact", "Sound"];
pub fn flat(m: &'static Api, bytes: Vec<u8>) -> R<Vec<u8>> { let d = open(m, bytes, "")?; d.edit(&Edit::Flatten { pages: all(&d) })?; d.save(false) }
pub fn sanitize(m: &'static Api, mut bytes: Vec<u8>, o: Sanitize) -> R<Vec<u8>> {
    if o.forms { bytes = flat(m, bytes)? }
    let mut a = Agac::load(m, &bytes)?;
    let names = agac::yol(["Names"]);
    if o.meta { a.each_mut(|d| for k in ["Metadata", "PieceInfo", "LastModified"] { d.remove(k.as_bytes()); }); a.d.trailer.remove(b"Info"); }
    if o.meta { crate::karart::clean_photos(&mut a) }
    if o.scripts { crate::karart::drop_actions(&mut a) }
    if o.files { if let Some(d) = a.inner_mut(&names) { d.remove(b"EmbeddedFiles"); } a.root_mut().remove(b"Collection"); a.each_mut(|d| { d.remove(b"AF"); }) }
    let mut drop: Vec<&str> = vec![];
    if o.links { drop.push("Link") }
    if o.files { drop.push("FileAttachment") }
    if o.forms { drop.push("Widget") }
    if o.notes { drop.extend(NOTES) }
    for p in a.pages() { a.keep_annots(p, |a, o| agac::dict(a.at(o)).is_none_or(|d| !drop.contains(&a.name(d, "Subtype").as_str()))) }
    if o.forms { a.root_mut().remove(b"AcroForm"); }
    a.finish(m)
}
/// Belgenin içindeki resimler. JPEG olanlar yeniden sıkıştırılmadan alınır.
pub fn extract_images(env: &Env, d: &Belge, base: &str) -> R<Vec<OutFile>> {
    let (m, count) = (d.m, d.page_count());
    let (mut out, mut had) = (vec![], HashSet::new());
    for i in 0..count {
        env.page(i, i, count);
        d.with_page(i, |page| {
            for o in images(d, page) { unsafe {
                let n = (m.FPDFImageObj_GetImageDataRaw)(o, std::ptr::null_mut(), 0) as usize;
                let mut raw = vec![0u8; n];
                if n > 0 { (m.FPDFImageObj_GetImageDataRaw)(o, raw.as_mut_ptr().cast(), n as _); }
                if n > 0 && !had.insert((n, raw[..n.min(4096)].to_vec())) { continue }
                let single = (m.FPDFImageObj_GetImageFilterCount)(o) == 1 && raw.starts_with(&[0xff, 0xd8]);
                let (ext, bytes) = if single { ("jpg", raw) } else {
                    let Some(b) = take_bitmap(d, (m.FPDFImageObj_GetBitmap)(o)) else { continue };
                    if b.width < 4 || b.height < 4 { continue }
                    ("png", png(b.width, b.height, &b.data))
                };
                out.push(OutFile { name: format!("{base}-s{}-{}.{ext}", i + 1, out.len() + 1), bytes: Bytes(bytes) });
            } }
            Ok(())
        })?;
    }
    Ok(out)
}

fn arg<T: DeserializeOwned>(a: &mut [Value], i: usize) -> Result<T, String> { serde_json::from_value(a.get_mut(i).map_or(Value::Null, Value::take)).map_err(|e| format!("Geçersiz istek: {e}")) }
fn or<T: DeserializeOwned>(a: &mut [Value], i: usize, v: T) -> Result<T, String> { if a.get(i).is_none_or(Value::is_null) { Ok(v) } else { arg(a, i) } }
fn out<T: Serialize>(r: R<T>) -> Result<Value, String> { r.map(|v| json!(v)).map_err(|e| e.message) }
fn pdf(r: R<Vec<u8>>) -> Result<Value, String> { out(r.map(Bytes)) }
/// Resim, sayfa ve kâğıt boyları.
#[derive(Deserialize)]
pub struct Size { pub width: f64, pub height: f64 }

#[derive(Deserialize)]
struct Named { title: String, #[serde(default)] comma: bool }
pub fn run(env: &Env, op: &str, mut a: Vec<Value>) -> Result<Value, String> {
    let m = env.m;
    let a = &mut a[..];
    /// İlk iki değişkeni bayt ve parola olan işler.
    macro_rules! doc { () => { open(m, arg::<Bytes>(a, 0)?.0, &or(a, 1, String::new())?).map_err(|e| e.message)? } }
    macro_rules! raw { () => { arg::<Bytes>(a, 0)?.0 } }
    macro_rules! s { ($i:expr) => { &or(a, $i, String::new())?[..] } }
    match op {
        "overlay" => pdf(katman::overlay(&arg::<Vec<_>>(a, 0)?)),
        "imagesToPdf" => pdf(images_to_pdf(&arg::<Vec<Bytes>>(a, 0)?, s!(1))),
        "textToPdf" => pdf(text_to_pdf(s!(0))),
        "unwritable" => Ok(json!(unwritable(s!(0)))),
        "loosen" => pdf(loosen(m, raw!(), s!(1))),
        "merge" => pdf(merge(env, arg(a, 0)?, or(a, 1, false)?)),
        "split" => out(split(env, raw!(), s!(1), &arg::<Vec<Vec<usize>>>(a, 2)?)),
        "splitBySize" => out(split_by_size(env, raw!(), s!(1), arg::<f64>(a, 2)? as usize)),
        "nup" => pdf(nup(&doc!(), arg(a, 2)?, arg(a, 3)?)),
        "redact" => out(crate::karart::redact(m, raw!(), s!(1), arg(a, 2)?, &arg::<Vec<String>>(a, 3)?)),
        "fillForm" => { let d = doc!(); out((|| { let done = crate::form::fill(&d, &arg::<Vec<crate::tel::Fill>>(a, 2).or_else(fail)?)?; crate::form::recalculate(&d)?; Ok(json!({ "bytes": Bytes(d.save(d.signature_count() > 0)?), "done": done })) })()) }
        "sanitize" => pdf(sanitize(m, raw!(), arg(a, 1)?)),
        "edits" => pdf((|| { let d = open(m, arg::<Bytes>(a, 0).unwrap_or_default().0, &or(a, 1, String::new()).unwrap_or_default())?; for e in &match arg::<Vec<Edit>>(a, 2) { Ok(l) => l, Err(e) => return fail(e) } { d.edit(e)? } d.save(false) })()),
        "info" => Ok(json!(doc!().info())),
        "exportText" => { let d = doc!(); let o: Named = arg(a, 4)?; pdf(crate::aktar::export_text(env, &d, &arg::<Vec<usize>>(a, 2)?, s!(3), &o.title, o.comma)) }
        "exportImages" => { let d = doc!(); out(crate::aktar::export_images(env, &d, &arg::<Vec<usize>>(a, 2)?, s!(3), arg(a, 4)?, s!(5))) }
        "extractImages" => { let d = doc!(); out(extract_images(env, &d, s!(2))) }
        "textless" => { let d = doc!(); out(arg::<Vec<usize>>(a, 2)?.into_iter().filter_map(|p| match d.with_text(p, |_, t| Ok(unsafe { (m.FPDFText_CountChars)(t) })) { Ok(n) => (n < 8).then_some(Ok(p)), Err(e) => Some(Err(e)) }).collect::<R<Vec<_>>>()) }
        "scannedPages" => { let d = doc!(); out(arg::<Vec<usize>>(a, 2)?.into_iter().filter_map(|p| match d.edit_page(p) { Ok(e) => e.scanned.then_some(Ok(p)), Err(e) => Some(Err(e)) }).collect::<R<Vec<_>>>()) }
        "resize" => pdf(crate::ek::resize(m, raw!(), &arg::<Vec<usize>>(a, 1)?, s!(2), arg(a, 3)?)),
        "onePage" => pdf(crate::ek::one_page(m, raw!(), arg(a, 1)?)),
        "booklet" => pdf(crate::ek::booklet(m, raw!(), s!(1))),
        "layerFrom" => pdf(crate::ek::layer_from(m, raw!(), &arg::<Vec<Size>>(a, 1)?)),
        "wash" => { let sizes = arg::<Vec<Size>>(a, 0)?; Ok(json!({ "over": Bytes(crate::ek::wash(&sizes, s!(1))), "under": Bytes(crate::ek::white(&sizes)) })) }
        "blankPages" => { let d = doc!(); out(crate::ek::blank_pages(env, &d, or(a, 2, false)?)) }
        "dropSignatures" => pdf(crate::ek::drop_signatures(m, raw!())),
        "dropImages" => out(crate::ek::drop_images(m, raw!())),
        "dropNotes" => pdf(sanitize(m, raw!(), Sanitize { notes: true, ..Default::default() })),
        "unlockForm" => out(crate::ek::unlock_form(m, raw!())),
        "repair" => out(crate::ek::repair(m, raw!())),
        "headline" => out(crate::ek::headline(&doc!())),
        "splitPhotos" => { let d = doc!(); out(crate::ek::split_photos(env, &d, &arg::<Vec<usize>>(a, 2)?, s!(3))) }
        "fullInfo" => out(crate::ek::full_info(env, raw!())),
        "exportNotes" => out(crate::fdf::export_notes(m, &raw!(), s!(1), s!(2))),
        "importNotes" => out(crate::fdf::import_notes(m, &raw!(), &arg::<Bytes>(a, 1)?.0)),
        "formValues" => out(crate::fdf::form_values(m, &raw!())),
        "exportForm" => out(crate::fdf::export_form(m, &raw!(), s!(1), s!(2))),
        "readForm" => out(crate::fdf::read_form(&raw!(), s!(1), or(a, 2, 1)?)),
        "searchFolder" => { let cache = or(a, 4, None::<String>)?; Ok(json!(crate::klasor::search_folder(env, s!(0), s!(1), &arg(a, 2)?, or(a, 3, false)?, cache.as_deref().map(std::path::Path::new)))) }
        "addField" => pdf(crate::alan::add_field(m, &raw!(), arg(a, 1)?, arg(a, 2)?, arg(a, 3)?)),
        "removeField" => pdf(crate::alan::remove_field(m, &raw!(), s!(1))),
        "drawing" => out(crate::cizim::drawing(m, &raw!())),
        "setLayers" => pdf(crate::cizim::set_layers(m, &raw!(), arg(a, 1)?)),
        "compare" => out(crate::karsi::compare(env, arg(a, 0)?, arg(a, 1)?, or(a, 2, false)?, or(a, 3, false)?)),
        "preflight" => out(crate::olcut::preflight(env, raw!(), s!(1))),
        "toPdfA" => out(crate::olcut::to_pdf_a(env, raw!(), arg(a, 1)?)),
        "media" => out(crate::gizli::media(m, &raw!(), or(a, 1, -1)?)),
        "scripts" => out(crate::gizli::scripts(m, &raw!())),
        "xfa" => out(crate::gizli::xfa(m, &raw!(), or(a, 1, false)?)),
        "dests" => out(crate::gizli::dests(m, &raw!())),
        "addDest" => pdf(crate::gizli::add_dest(m, &raw!(), s!(1), arg(a, 2)?, arg(a, 3)?)),
        "scanOpen" => out(crate::tarama::scan_open(env, raw!(), s!(1), s!(2), or(a, 3, false)?, arg(a, 4)?)),
        "scanRun" => out(crate::tarama::scan_run(env, arg(a, 0)?, arg(a, 1)?)),
        _ => Err(format!("Geçersiz iş: {op}"))
    }
}
pub fn kb(n: usize) -> String { crate::ek::tr(round(n as f64 / 1024.0).max(1.0), 0) }
#[cfg(test)]
mod tests {
    #[test] fn letters_missing_from_the_own_font_are_told() {
        assert_eq!(super::unwritable("çığ ĞİŞ\n\t1,5 €"), "");
        assert_eq!(super::unwritable("a😀b漢😀\u{c}\u{feff}"), "漢😀");
    }
}
