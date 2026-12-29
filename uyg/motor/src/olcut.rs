//! Arşiv, baskı ve erişilebilirlik ön denetimi ile PDF/A'ya çevirme. Denetim, resmî bir doğrulayıcının yerini tutmaz.
use crate::agac::{self, Agac, ascii, decoded, dict, n, name, nums, obj, packed, say, stream, text};
use crate::belge::{Belge, R, fail, pdf_date, round};
use crate::duzen::trim;
use crate::ek::{Line, Report};
use crate::isler::{Env, Sanitize, open, sanitize};
use crate::karsi::{unique, words};
use crate::katman::{Item, Sheet, lay, overlay};
use crate::pdfium::H;
use crate::tara::{Usage, font_info, scan_page};
use crate::tel::{Bytes, Edit, Lay};
use chrono::{DateTime, Utc};
use lopdf::{Dictionary, Object, ObjectId};
use md5::{Digest, Md5};
use regex::Regex;
use serde::Serialize;

const MEDIA: [&str; 5] = ["Movie", "Sound", "Screen", "3D", "RichMedia"];
const ACTIONS: [&str; 11] = ["JavaScript", "Launch", "Sound", "Movie", "ResetForm", "ImportData", "Hide", "SetOCGState", "Rendition", "Trans", "GoTo3DView"];
fn banned(k: &str) -> bool { MEDIA.contains(&k) || k == "TrapNet" }
fn title(p: &str) -> &'static str { match p { "a" => "PDF/A (arşiv)", "x" => "PDF/X-4 (baskı)", "e" => "PDF/E (teknik belge)", "ua" => "PDF/UA (erişilebilirlik)", _ => "Baskı öncesi genel" } }
/// "Sayfa 1, 2, 5" biçimi; uzun listeler kısalır.
fn within(p: &[usize]) -> String { let l = p.iter().take(8).map(|x| (x + 1).to_string()).collect::<Vec<_>>().join(", "); if p.len() > 8 { format!("{l} ve {} sayfa daha", p.len() - 8) } else { l } }
fn flag(a: &Agac, d: &Dictionary) -> i64 { a.num(d, "F").unwrap_or(0.0) as i64 }
fn hidden(a: &Agac, d: &Dictionary) -> bool { flag(a, d) & (2 | 32) != 0 }
fn drawn(a: &Agac, d: &Dictionary) -> bool { a.dict(d, "AP").is_some_and(|p| !a.get(p, "N").is_null()) }
fn lzw(a: &Agac, d: &Dictionary) -> bool { match a.get(d, "Filter") { Object::Array(l) => l.iter().any(|o| name(a.at(o)) == "LZWDecode"), o => name(o) == "LZWDecode" } }

struct Inceleme<'a> { usage: Vec<Usage<'a>>, missing: Vec<(String, Vec<usize>)> }
impl Inceleme<'_> { fn by(&self, f: impl Fn(&Usage) -> bool) -> Vec<usize> { self.usage.iter().enumerate().filter(|(_, u)| f(u)).map(|x| x.0).collect() } }
fn inspect(a: &Agac) -> Inceleme<'_> {
    let usage: Vec<Usage> = a.pages().into_iter().map(|p| scan_page(a, p)).collect();
    let mut missing: Vec<(String, Vec<usize>)> = vec![];
    for (i, u) in usage.iter().enumerate() { for f in &u.fonts {
        let (name, inside) = font_info(a, f);
        if inside { continue }
        match missing.iter_mut().find(|m| m.0 == name) { Some(m) => if m.1.last() != Some(&i) { m.1.push(i) }, None => missing.push((name, vec![i])) }
    } }
    Inceleme { usage, missing }
}
struct Yaz(Vec<Line>);
impl Yaz {
    fn put(&mut self, t: String, state: &'static str, pages: &[usize]) { self.0.push(Line { text: if pages.is_empty() { t } else { format!("{t} (sayfa {})", within(pages)) }, state: Some(state), page: pages.first().map(|p| *p as i64) }) }
    fn say(&mut self, good: bool, ok: impl Into<String>, bad: impl Into<String>, pages: &[usize]) { if good { self.put(ok.into(), "ok", &[]) } else { self.put(bad.into(), "bad", pages) } }
    fn note(&mut self, t: impl Into<String>, pages: &[usize]) { self.put(t.into(), "info", pages) }
    fn fonts(&mut self, missing: &[(String, Vec<usize>)]) { if missing.is_empty() { self.put("Bütün yazı tipleri gömülü".into(), "ok", &[]) } for (n, p) in missing { self.put(format!("“{n}” yazı tipi gömülü değil"), "bad", p) } }
}
#[derive(Clone, Copy)]
struct Resimler { page: usize, dpi: f64 }
fn check(a: &Agac, profile: &str, images: &[Resimler]) -> Vec<Line> {
    let mut y = Yaz(vec![]);
    let seen = inspect(a);
    let root = a.root();
    let goal: Vec<(String, f64)> = a.list(root, "OutputIntents").into_iter().flatten().filter_map(|o| dict(a.at(o))).map(|d| (a.name(d, "S"), stream(a.get(d, "DestOutputProfile")).and_then(|s| a.num(&s.dict, "N")).unwrap_or(0.0))).collect();
    let xmp = stream(a.get(root, "Metadata")).map_or(String::new(), |s| String::from_utf8_lossy(&decoded(s)).into_owned());
    let names = a.dict(root, "Names");
    let mut scripts = names.is_some_and(|n| !a.get(n, "JavaScript").is_null());
    let (mut acts, mut old, mut transfer, mut smooth, mut figures, mut silent) = (false, false, false, false, 0, 0);
    a.each(|d| {
        let s = a.name(d, "S");
        if s == "JavaScript" { scripts = true }
        if ACTIONS.contains(&&*s) && (d.has(b"JS") || d.has(b"F") || d.has(b"Type") || ["Launch", "ResetForm", "Hide"].contains(&&*s)) { acts = true }
        if d.has(b"AA") { acts = true }
        if lzw(a, d) { old = true }
        if d.has(b"TR") || d.has(b"HTP") || d.has(b"TR2") && a.name(d, "TR2") != "Default" { transfer = true }
        if agac::is_true(a.get(d, "Interpolate")) { smooth = true }
        if s == "Figure" && d.has(b"P") { figures += 1; if a.text(d, "Alt").is_empty() && a.text(d, "ActualText").is_empty() { silent += 1 } }
    });
    let pages = a.pages();
    let annots = |f: &dyn Fn(&Dictionary, &str) -> bool| -> Vec<usize> { pages.iter().enumerate().filter(|(_, p)| a.annots(**p).iter().any(|(_, d)| f(d, &a.name(d, "Subtype")))).map(|x| x.0).collect() };
    let files = names.is_some_and(|n| !a.get(n, "EmbeddedFiles").is_null()) || !annots(&|_, k| k == "FileAttachment").is_empty();
    let (archive, press) = (profile == "a", profile == "x" || profile == "print");
    if ["a", "x", "e"].contains(&profile) { y.fonts(&seen.missing) }
    if profile != "print" { y.say(!a.d.is_encrypted(), "Şifre yok", "Belge şifreli", &[]) }
    if ["a", "x", "e"].contains(&profile) {
        y.say(!scripts && !acts, "JavaScript ve yasak işlem yok", if scripts { "Belgede JavaScript var" } else { "Kendiliğinden çalışan ya da yasak bir işlem var" }, &[]);
        y.say(!old, "Yasak sıkıştırma yok", "LZW sıkıştırması kullanılmış", &[]);
    }
    if archive || profile == "x" { let media = annots(&|_, k| MEDIA.contains(&k)); y.say(media.is_empty(), "Ses, video ve 3B içerik yok", "Ses, video ya da 3B içerik var", &media) }
    if archive {
        let claim = Regex::new(r#"pdfaid:part(?:>|=")\s*(\d)"#).unwrap().captures(&xmp).map(|c| c[1].to_string());
        y.say(claim.is_some(), format!("Belge kendini PDF/A-{} olarak tanıtıyor", claim.as_deref().unwrap_or("")), "Belgede PDF/A tanımı yok", &[]);
        let target = goal.iter().find(|g| g.0 == "GTS_PDFA1").map_or(0.0, |g| g.1);
        y.say(target > 0.0, "Çıktı renk profili var", "Çıktı renk profili yok", &[]);
        let (cmyk, rgb) = (seen.by(|u| u.has("cmyk")), seen.by(|u| u.has("rgb")));
        y.say(cmyk.is_empty() || target == 4.0, "CMYK renkler tanımlı", "Profilsiz CMYK renk var", &cmyk);
        y.say(rgb.is_empty() || target == 3.0, "RGB renkler tanımlı", "Profilsiz RGB renk var", &rgb);
        y.say(!transfer && !smooth, "Yasak çizim ayarı yok", "Aktarım eğrisi ya da resim yumuşatma ayarı var", &[]);
        let look = annots(&|d, k| k != "Popup" && k != "Link" && !drawn(a, d));
        y.say(look.is_empty(), "Bütün notların görünümü var", "Görünümü olmayan not ya da alan var", &look);
        let flags = annots(&|d, k| { let f = flag(a, d); k != "Popup" && (f & 4 == 0 || f & (1 | 2 | 32) != 0) });
        y.say(flags.is_empty(), "Not ayarları uygun", "Yazdırılmayan ya da gizli not var", &flags);
        y.say(!files || claim.as_deref() == Some("3"), if files { "Ekler PDF/A-3 ile uyumlu" } else { "Ek yok" }, "Ekli dosya var; yalnızca PDF/A-3 ek taşıyabilir", &[]);
        y.say(!a.dict(root, "AcroForm").is_some_and(|f| f.has(b"XFA")), "XFA formu yok", "XFA formu var", &[]);
        let ps = seen.by(|u| u.ps);
        y.say(ps.is_empty(), "PostScript parçası yok", "PostScript parçası var", &ps);
        y.note("Yazı tiplerinin iç tutarlılığı ve bütün PDF/A kuralları denetlenmez. Resmî teslimden önce veraPDF gibi bir doğrulayıcı kullan.", &[]);
    }
    if press {
        if profile == "x" { y.say(goal.iter().any(|g| g.0 == "GTS_PDFX"), "Baskı koşulu (OutputIntent) var", "Baskı koşulu (OutputIntent) yok", &[]) }
        let rgb = seen.by(|u| u.has("rgb"));
        if rgb.is_empty() { y.put("RGB renk yok".into(), "ok", &[]) } else { y.note("RGB renk var; matbaa CMYK isteyebilir", &rgb) }
        let trim: Vec<usize> = pages.iter().enumerate().filter(|(_, p)| !a.page(**p).has(b"TrimBox") && !a.page(**p).has(b"ArtBox")).map(|x| x.0).collect();
        y.say(trim.is_empty(), "Kesim sınırı bütün sayfalarda var", "Kesim sınırı (TrimBox) yok", &trim);
        let bleed: Vec<usize> = pages.iter().enumerate().filter(|(_, p)| { let (t, b) = (a.box_of(**p, "TrimBox"), a.box_of(**p, "BleedBox")); b.w - t.w < 16.0 || b.h - t.h < 16.0 }).map(|x| x.0).collect();
        y.say(bleed.is_empty(), "En az 3 mm taşma payı var", "3 mm taşma payı yok", &bleed);
        let low: Vec<Resimler> = images.iter().filter(|i| i.dpi < 200.0).copied().collect();
        let least = low.iter().map(|l| l.dpi).fold(f64::INFINITY, f64::min);
        let mut at: Vec<usize> = vec![];
        for l in &low { if !at.contains(&l.page) { at.push(l.page) } }
        y.say(low.is_empty(), if images.is_empty() { "Resim yok" } else { "Resimlerin çözünürlüğü yeterli" }, format!("200 dpi altında resim var, en düşüğü {} dpi", if least.is_finite() { round(least) } else { 0.0 }), &at);
        let mut spots: Vec<&str> = vec![];
        for s in seen.usage.iter().flat_map(|u| &u.spots) { if !spots.contains(&&**s) { spots.push(s) } }
        y.note(if spots.is_empty() { "Özel renk yok".into() } else { format!("Özel renkler: {}", spots.join(", ")) }, &[]);
        let clear = seen.by(|u| u.transparent);
        if !clear.is_empty() { y.note("Saydamlık var; eski baskı sistemleri düzleştirme isteyebilir", &clear) }
        if profile == "print" { y.fonts(&seen.missing) }
        let extra = annots(&|_, k| !["Link", "Popup", "PrinterMark", "TrapNet"].contains(&k));
        if !extra.is_empty() { y.note("Sayfada not ya da form alanı var", &extra) }
    }
    if profile == "ua" {
        let on = |k: &str, v: &str| a.dict(root, k).is_some_and(|d| agac::is_true(a.get(d, v)));
        y.say(on("MarkInfo", "Marked") && a.dict(root, "StructTreeRoot").is_some(), "Belge etiketli", "Belge etiketli değil; ekran okuyucu başlıkları ve sırayı bilemez", &[]);
        let lang = a.text(root, "Lang");
        y.say(!lang.is_empty(), format!("Dil: {lang}"), "Belgenin dili yazılmamış", &[]);
        y.say(!trim(&info(a, "Title")).is_empty(), "Belge başlığı var", "Belge başlığı yok", &[]);
        y.say(on("ViewerPreferences", "DisplayDocTitle"), "Pencerede başlık gösteriliyor", "Pencerede başlık yerine dosya adı gösteriliyor", &[]);
        y.say(silent == 0, if figures > 0 { "Resimlerin açıklaması var" } else { "Etiketli resim yok" }, format!("{figures} resimden {silent} tanesinin açıklaması yok"), &[]);
        let tabs: Vec<usize> = annots(&|_, _| true).into_iter().filter(|i| a.name(a.page(pages[*i]), "Tabs") != "S").collect();
        y.say(tabs.is_empty(), "Sekme sırası belge yapısına göre", "Sekme sırası belge yapısına göre değil", &tabs);
        let mute = annots(&|d, k| k == "Widget" && a.text(d, "TU").is_empty() && a.dict(d, "Parent").is_none_or(|p| a.text(p, "TU").is_empty()));
        y.say(mute.is_empty(), "Form alanlarının açıklaması tam", "Açıklaması olmayan form alanı var", &mute);
        y.fonts(&seen.missing);
        let empty = seen.by(|u| u.fonts.is_empty() && !u.images.is_empty());
        y.say(empty.is_empty(), "Yalnızca resimden oluşan sayfa yok", "Yalnızca resimden oluşan sayfa var; yazıları tanıt", &empty);
        y.note("Okuma sırasının ve açıklamaların doğruluğunu ancak insan denetleyebilir.", &[]);
    }
    if profile == "e" { y.note("PDF/E için temel koşullar denetlendi; 3B içerik denetlenmez.", &[]) }
    y.0
}
fn info(a: &Agac, k: &str) -> String { a.d.trailer.get(b"Info").ok().and_then(|o| dict(a.at(o))).map_or(String::new(), |d| a.text(d, k)) }
/// Resimlerin sayfadaki gerçek çözünürlüğü.
fn resolutions(d: &Belge) -> R<Vec<Resimler>> {
    fn walk(d: &Belge, o: H, page: usize, p: H, out: &mut Vec<Resimler>) { unsafe {
        let kind = (d.m.FPDFPageObj_GetType)(o);
        if kind == 5 { for i in 0..(d.m.FPDFFormObj_CountObjects)(o).max(0) { walk(d, (d.m.FPDFFormObj_GetObject)(o, i as _), page, p, out) } }
        let mut b = [0u32; 16];
        if kind == 3 && (d.m.FPDFImageObj_GetImageMetadata)(o, p, b.as_mut_ptr()) != 0 { let (x, y) = (f32::from_bits(b[2]), f32::from_bits(b[3])); if x > 0.0 && y > 0.0 && b[0] > 8 { out.push(Resimler { page, dpi: x.min(y) as f64 }) } }
    } }
    let mut out = vec![];
    for i in 0..d.page_count() { d.with_page(i, |p| { for k in 0..unsafe { (d.m.FPDFPage_CountObjects)(p) } { walk(d, unsafe { (d.m.FPDFPage_GetObject)(p, k) }, i, p, &mut out) } Ok(()) })? }
    Ok(out)
}
pub fn preflight(env: &Env, bytes: Vec<u8>, profile: &str) -> R<Report> {
    let a = Agac::load(env.m, &bytes)?;
    let images = if profile == "x" || profile == "print" { resolutions(&open(env.m, bytes, "")?)? } else { vec![] };
    let mut lines = check(&a, profile, &images);
    let bad = lines.iter().filter(|l| l.state == Some("bad")).count();
    lines.sort_by_key(|l| match l.state { Some("bad") => 0, Some("info") => 1, _ => 2 });
    Ok(Report { title: format!("{}: {}", title(profile), if bad > 0 { format!("{bad} sorun") } else { "sorun bulunmadı".into() }), lines, text: None })
}

/// Standart sRGB tanımından üretilen küçük ICC profili; başka bir firmanın profili kullanılmaz.
fn srgb() -> Vec<u8> {
    let s15 = |n: f64| (round(n * 65536.0) as i32).to_be_bytes();
    let xyz = |v: [f64; 3]| [&b"XYZ \0\0\0\0"[..], &v.map(s15).concat()].concat();
    let name = "sRGB IEC61966-2.1 (MED-PDF)";
    let mut desc = [&b"desc\0\0\0\0"[..], &(name.len() as u32 + 1).to_be_bytes(), name.as_bytes()].concat();
    desc.resize(12 + name.len() + 1 + 78, 0);
    let mut curve = [&b"curv\0\0\0\0"[..], &1024u32.to_be_bytes()].concat();
    for i in 0..1024 { let v = i as f64 / 1023.0; curve.extend((round(65535.0 * if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }) as u16).to_be_bytes()) }
    let data = [desc, b"text\0\0\0\0Kamu mali\0".to_vec(), xyz([0.9642, 1.0, 0.8249]), xyz([0.4360, 0.2225, 0.0139]), xyz([0.3851, 0.7169, 0.0971]), xyz([0.1431, 0.0606, 0.7141]), curve];
    let tags: [(&[u8; 4], usize); 9] = [(b"desc", 0), (b"cprt", 1), (b"wtpt", 2), (b"rXYZ", 3), (b"gXYZ", 4), (b"bXYZ", 5), (b"rTRC", 6), (b"gTRC", 6), (b"bTRC", 6)];
    let (mut body, mut at, start) = (vec![], vec![], 128 + 4 + tags.len() * 12);
    for d in &data { at.push((start + body.len()) as u32); body.extend(d); while body.len() % 4 != 0 { body.push(0) } }
    let mut h = vec![0u8; 128];
    let mut put = |i: usize, b: &[u8]| h[i..i + b.len()].copy_from_slice(b);
    put(0, &((start + body.len()) as u32).to_be_bytes()); put(8, &0x0210_0000u32.to_be_bytes()); put(12, b"mntrRGB XYZ "); put(24, &[2026u16, 1, 1].map(u16::to_be_bytes).concat()); put(36, b"acsp"); put(68, &[0.9642, 1.0, 0.8249].map(s15).concat());
    h.extend((tags.len() as u32).to_be_bytes());
    for (k, i) in tags { h.extend(k); h.extend(at[i].to_be_bytes()); h.extend((data[i].len() as u32).to_be_bytes()) }
    h.extend(body);
    h
}
#[derive(Serialize)]
pub struct Arsiv { pub bytes: Option<Bytes>, pub pictures: Vec<usize>, pub dropped: Vec<String>, pub lines: Vec<Line> }
/// PDF/A'ya çevirir. Kurala uymayan sayfa görüntüye döner ve yazısı görünmez katman olarak kalır.
pub fn to_pdf_a(env: &Env, mut bytes: Vec<u8>, part: u32) -> R<Arsiv> {
    let m = env.m;
    env.progress("Belge inceleniyor", 5.0);
    let mut dropped: Vec<String> = vec![];
    let (media, pictures) = {
        let a = Agac::load(m, &bytes)?;
        let pages = a.pages();
        let any = |f: &dyn Fn(&Dictionary, &str) -> bool| pages.iter().any(|p| a.annots(*p).iter().any(|(_, d)| f(d, &a.name(d, "Subtype"))));
        if part == 2 && (a.dict(a.root(), "Names").is_some_and(|n| !a.get(n, "EmbeddedFiles").is_null()) || any(&|_, k| k == "FileAttachment")) { return fail("Belgede ekli dosya var. Eklerin kalması için PDF/A-3 seç ya da önce ekleri çıkar.") }
        if any(&|d, k| k != "Popup" && hidden(&a, d)) { dropped.push("Gizli not ve alanlar".into()) }
        // Görünümü kaydedilmemiş dolu form alanı, yalnızca çizilirken oluşur; o sayfa da görüntüye çevrilir.
        let bare = |d: &Dictionary| -> bool {
            if a.name(d, "Subtype") != "Widget" || drawn(&a, d) || hidden(&a, d) { return false }
            let mut x = Some(d);
            for _ in 0..20 { let Some(d) = x else { break }; if d.has(b"V") || d.has(b"MK") { return true } x = a.dict(d, "Parent") }
            false
        };
        let seen = inspect(&a);
        let fields = pages.iter().enumerate().filter(|(_, p)| a.annots(**p).iter().any(|(_, d)| bare(d))).map(|x| x.0);
        (any(&|_, k| banned(k)), unique(fields.chain(seen.missing.iter().flat_map(|m| m.1.iter().copied())).chain(seen.by(|u| u.has("cmyk") || u.ps))))
    };
    if !pictures.is_empty() {
        let d = open(m, bytes, "")?;
        let (all, sizes) = (words(&d)?, d.info().pages);
        let mut sheets = vec![];
        for (k, &i) in pictures.iter().enumerate() {
            env.progress(&format!("{}. sayfa görüntüye çevriliyor", i + 1), 10.0 + 60.0 * k as f64 / pictures.len() as f64);
            sheets.push(Sheet { w: sizes[i].width, h: sizes[i].height, items: all.iter().filter(|w| w.page == i && w.rect.w > 0.5 && w.rect.h > 0.5).map(|w| Item::Text { text: w.text.clone(), x: w.rect.x, y: w.rect.y + w.rect.h * 0.8, size: (w.rect.h * 0.85).max(1.0), hidden: true, width: Some(w.rect.w), color: None, opacity: None, angle: None, align: None, bold: false }).collect() });
            d.rasterize(i, 200.0, false, |_, _| ())?;
        }
        let (layer, pages): (_, Vec<Lay>) = (overlay(&sheets)?, pictures.iter().enumerate().map(|(source, &page)| Lay { page, source }).collect());
        bytes = d.save(false)?;
        // PDFium her sayfayı yazarken bütün belgeyi gezer; uygun belgede katman doğrudan eklenir.
        match lay(&bytes, "", &layer, "yazi", false, &pages, &sizes) {
            Some((b, rest)) if rest.is_empty() => bytes = b,
            _ => { d.edit(&Edit::Overlay { tag: "yazi".into(), under: false, pages, pdf: Bytes(layer) })?; bytes = d.save(false)? }
        }
    }
    env.progress("Kurallara uyduruluyor", 80.0);
    bytes = sanitize(m, bytes, Sanitize { scripts: true, ..Default::default() })?;
    let mut a = Agac::load(m, &bytes)?;
    if media { dropped.push("Ses, video ve 3B içerik".into()) }
    for p in a.pages() {
        a.keep_annots(p, |a, o| { let Some(d) = dict(a.at(o)) else { return false }; let k = a.name(d, "Subtype"); !(k != "Popup" && hidden(a, d)) && !banned(&k) });
        a.keep_annots(p, |a, o| { let d = dict(a.at(o)).unwrap(); let k = a.name(d, "Subtype"); let bare = !["Popup", "Link", "Widget"].contains(&&*k) && !drawn(a, d); if bare { DROPPED.with_borrow_mut(|l| l.push(format!("{k} türünde, görünümü olmayan not"))) } !bare });
        dropped.extend(DROPPED.take());
        // Değişecekler önce okunur; notun ögeleri başka nesnelerde duruyor olabilir.
        let plan: Vec<(bool, Option<Dictionary>, bool)> = a.annots(p).iter().map(|(_, d)| (a.dict(d, "A").is_some_and(|x| ACTIONS.contains(&&*a.name(x, "S"))), a.dict(d, "AP").cloned(), !["Popup", "Link"].contains(&&*a.name(d, "Subtype")) && !drawn(&a, d))).collect();
        let blank = plan.iter().any(|x| x.2).then(|| a.add(agac::new_stream(obj([("Type", n("XObject")), ("Subtype", n("Form")), ("BBox", nums(&[0.0, 0.0, 1.0, 1.0]))]), "")));
        let mut i = 0;
        a.each_annot(p, |d| {
            let (act, look, bare) = &plan[i];
            i += 1;
            if *act { d.remove(b"A"); }
            if *bare { d.set("AP", obj([("N", blank.clone().unwrap())])) } else if let Some(l) = look { let mut l = l.clone(); l.remove(b"D"); l.remove(b"R"); d.set("AP", l) }
            if d.get(b"Subtype").map_or(String::new(), name) != "Popup" { let f = d.get(b"F").and_then(Object::as_i64).unwrap_or(0); d.set("F", (f | 4) & !(1 | 2 | 32 | 256)) }
        });
    }
    let old: Vec<ObjectId> = a.d.objects.iter().filter(|(_, o)| stream(o).is_some_and(|s| lzw(&a, &s.dict))).map(|x| *x.0).collect();
    for id in old {
        let Some(s) = a.d.objects.get(&id).and_then(stream) else { continue };
        let plain = decoded(s);
        if plain.is_empty() && !s.content.is_empty() { continue } // çözülemeyen akış bozulmasın; son denetim bildirir
        let mut own = s.dict.clone();
        for k in ["Filter", "DecodeParms", "Length"] { own.remove(k.as_bytes()); }
        a.d.set_object(id, packed(own, plain));
    }
    let keep: std::collections::HashSet<ObjectId> = a.d.objects.iter().filter(|(_, o)| name(o) == "Default").map(|x| *x.0).collect();
    a.each_mut(|d| {
        for k in ["TR", "HTP"] { d.remove(k.as_bytes()); }
        if d.get(b"TR2").is_ok_and(|o| name(o) != "Default" && !o.as_reference().is_ok_and(|r| keep.contains(&r))) { d.remove(b"TR2"); }
        if d.get(b"Interpolate").is_ok_and(agac::is_true) { d.set("Interpolate", false) }
        if d.get(b"Subtype").map_or(String::new(), name) == "Image" { d.remove(b"Alternates"); d.remove(b"OPI"); }
    });
    if let Some(f) = a.inner_mut(&agac::yol(["AcroForm"])) { if f.remove(b"XFA").is_some() { dropped.push("XFA form tanımı".into()) } f.remove(b"NeedAppearances"); }
    let tidy = |d: &mut Dictionary| { d.remove(b"AS"); if !d.has(b"Name") { d.set("Name", say("Varsayılan")) } };
    if let Some(d) = a.inner_mut(&agac::yol(["OCProperties", "D"])) { tidy(d) }
    if let Some(mut l) = a.dict(a.root(), "OCProperties").and_then(|o| a.list(o, "Configs")).cloned() {
        for o in &mut l { let mut d = dict(a.at(o)).cloned().unwrap_or_default(); tidy(&mut d); *o = d.into() }
        if let Some(o) = a.inner_mut(&agac::yol(["OCProperties"])) { o.set("Configs", Object::Array(l)) }
    }
    for k in ["Requirements", "NeedsRendering"] { a.root_mut().remove(k.as_bytes()); }
    if part == 3 { attach_files(&mut a) }
    let icc = a.add(packed(obj([("N", Object::Integer(3))]), srgb()));
    let s = || ascii("sRGB IEC61966-2.1");
    a.root_mut().set("OutputIntents", Object::Array(vec![obj([("Type", n("OutputIntent")), ("S", n("GTS_PDFA1")), ("OutputConditionIdentifier", s()), ("RegistryName", ascii("http://www.color.org")), ("Info", s()), ("DestOutputProfile", icc)]).into()]));
    stamp(&mut a, part);
    // Son yazımı PDFium yapmaz: kimlik ve üst veri buradaki gibi kalmalı.
    let cleaned = a.finish(m)?;
    let mut last = Agac::load(m, &cleaned)?;
    let id = Object::String(Md5::digest(&cleaned).to_vec(), lopdf::StringFormat::Hexadecimal);
    last.d.trailer.set("ID", Object::Array(vec![id.clone(), id]));
    let result = last.save()?;
    env.progress("Sonuç denetleniyor", 95.0);
    let lines = check(&Agac::load(m, &result)?, "a", &[]);
    let mut once: Vec<String> = vec![];
    for d in dropped { if !once.contains(&d) { once.push(d) } }
    Ok(Arsiv { bytes: (!lines.iter().any(|l| l.state == Some("bad"))).then_some(Bytes(result)), pictures, dropped: once, lines })
}
thread_local! { static DROPPED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(vec![]) }; }
fn pdf_time(d: DateTime<Utc>) -> Object { ascii(&d.format("D:%Y%m%d%H%M%SZ").to_string()) }
fn stamp(a: &mut Agac, part: u32) {
    let xml = |s: &str| crate::aktar::esc(s);
    let [title, author, subject, keywords, creator] = ["Title", "Author", "Subject", "Keywords", "Creator"].map(|k| info(a, k));
    let now = Utc::now();
    let made = pdf_date(&info(a, "CreationDate")).and_then(DateTime::from_timestamp_millis).unwrap_or(now);
    let mut d = Dictionary::new();
    for (k, v) in [("Title", &title), ("Author", &author), ("Subject", &subject), ("Keywords", &keywords), ("Creator", &creator)] { if !v.is_empty() { d.set(k, say(v)) } }
    d.set("Producer", say("MED-PDF")); d.set("CreationDate", pdf_time(made)); d.set("ModDate", pdf_time(now));
    let r = a.add(d);
    a.d.trailer.set("Info", r);
    let iso = |d: DateTime<Utc>| d.format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let opt = |v: &str, s: String| if v.is_empty() { String::new() } else { s };
    let packet = format!("<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmlns:pdfaid=\"http://www.aiim.org/pdfa/ns/id/\">\n<pdfaid:part>{part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>\n<dc:format>application/pdf</dc:format>{}\n<pdf:Producer>MED-PDF</pdf:Producer>\n{}<xmp:CreateDate>{}</xmp:CreateDate><xmp:ModifyDate>{}</xmp:ModifyDate>\n</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end=\"w\"?>",
        crate::ustveri::tags(&[("Title", &title), ("Author", &author), ("Subject", &subject), ("Keywords", &keywords)]), opt(&creator, format!("<xmp:CreatorTool>{}</xmp:CreatorTool>", xml(&creator))), iso(made), iso(now));
    let meta = a.add(agac::new_stream(obj([("Type", n("Metadata")), ("Subtype", n("XML"))]), packet));
    a.root_mut().set("Metadata", meta);
}
/// PDF/A-3 her ek için tür ve belgeyle ilişki ister.
fn attach_files(a: &mut Agac) {
    let specs: Vec<ObjectId> = a.d.objects.iter().filter(|(_, o)| dict(o).is_some_and(|d| a.dict(d, "EF").is_some())).map(|x| *x.0).collect();
    let now = pdf_time(Utc::now());
    for id in &specs {
        let d = a.d.get_dictionary(*id).unwrap();
        let name = [text(a.get(d, "UF")), text(a.get(d, "F")), "ek".into()].into_iter().find(|s| !s.is_empty()).unwrap();
        let inner: Vec<ObjectId> = a.dict(d, "EF").unwrap().iter().filter_map(|(_, o)| o.as_reference().ok()).collect();
        let d = a.d.get_dictionary_mut(*id).unwrap();
        if !d.has(b"AFRelationship") { d.set("AFRelationship", n("Unspecified")) }
        d.set("UF", say(&name)); d.set("F", say(&name));
        for r in inner {
            let Some(mut p) = a.d.objects.get(&r).and_then(stream).map(|s| a.dict(&s.dict, "Params").cloned().unwrap_or_default()) else { continue };
            if !p.has(b"ModDate") { p.set("ModDate", now.clone()) }
            if let Some(Object::Stream(s)) = a.d.objects.get_mut(&r) { if !s.dict.has(b"Subtype") { s.dict.set("Subtype", n("application/octet-stream")) } s.dict.set("Params", p) }
        }
    }
    if !specs.is_empty() { a.root_mut().set("AF", Object::Array(specs.into_iter().map(Object::Reference).collect())) }
}
