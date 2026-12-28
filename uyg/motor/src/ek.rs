//! Sayfa düzeni, topluca temizleme, onarma ve belge raporu.
use crate::agac::{self, Agac, Kutu, new_stream, nums, obj, stream};
use crate::belge::{Belge, Kind, R, View, fail, round};
use crate::duzen::{Block, layout, len16, png, text_of};
use crate::isler::{Env, OutFile, Size, flat, open};
use crate::katman::Defter;
use crate::pdfium::Api;
use crate::tara;
use crate::tel::Bytes;
use crate::yaz::n;
use lopdf::{Document, Object, ObjectId};
use regex::Regex;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::LazyLock;

/// Araçların gösterdiği rapor.
#[derive(Serialize, Default, Clone)]
pub struct Line { pub text: String, #[serde(skip_serializing_if = "Option::is_none")] pub page: Option<i64>, #[serde(skip_serializing_if = "Option::is_none")] pub state: Option<&'static str> }
#[derive(Serialize, Default)]
pub struct Report { pub title: String, pub lines: Vec<Line>, #[serde(skip_serializing_if = "Option::is_none")] pub text: Option<String> }
#[derive(Serialize)]
pub struct Counted { pub bytes: Bytes, pub count: usize }

/// Türkçe yazılmış sayı.
pub fn tr(v: f64, digits: usize) -> String {
    let k = 10f64.powi(digits as i32);
    let s = format!("{:.digits$}", (v.abs() * k + 1e-9).round() / k);
    let (a, b) = s.split_once('.').map_or((&s[..], ""), |(a, b)| (a, b.trim_end_matches('0')));
    let whole: String = a.chars().enumerate().flat_map(|(i, c)| [(i > 0 && (a.len() - i) % 3 == 0).then_some('.'), Some(c)]).flatten().collect();
    format!("{}{whole}{}{b}", if v < 0.0 && s.bytes().any(|c| (b'1'..=b'9').contains(&c)) { "-" } else { "" }, if b.is_empty() { "" } else { "," })
}
fn paper(k: &str) -> (f64, f64) { match k { "a3" => (841.89, 1190.55), "a5" => (419.53, 595.28), "letter" => (612.0, 792.0), "legal" => (612.0, 1008.0), _ => (595.28, 841.89) } }

/// Desen ve renk geçişleri sayfanın ölçeğini izlemez; dizeyleri ayrıca büyütülür. Kaynaklar başka sayfayla paylaşılıyor olabileceği için kopyalanır.
fn scale_patterns(a: &mut Agac, p: ObjectId, s: f64) {
    let Some(res) = agac::dict(a.inherited(p, "Resources")) else { return };
    let mut own = res.clone();
    let Some(list) = a.dict(res, "Pattern").cloned() else { a.page_mut(p).set("Resources", own); return };
    let mut next = lopdf::Dictionary::new();
    for (k, v) in list.iter() {
        let mut o = a.at(v).clone();
        let d = match &mut o { Object::Stream(s) => &mut s.dict, Object::Dictionary(d) => d, _ => { next.set(k.clone(), v.clone()); continue } };
        let m = a.numbers(d, "Matrix");
        let m = if m.len() == 6 { m } else { vec![1.0, 0.0, 0.0, 1.0, 0.0, 0.0] };
        d.set("Matrix", nums(&m.iter().map(|x| x * s).collect::<Vec<_>>()));
        let r = a.add(o);
        next.set(k.clone(), r);
    }
    own.set("Pattern", next);
    a.page_mut(p).set("Resources", own);
}
/// Notların sayfadaki yerleri ölçekle birlikte değişir.
fn scale_notes(a: &mut Agac, p: ObjectId, s: f64) {
    let scaled = |a: &Agac, o: &Object| -> Option<Object> { Some(Object::Array(agac::list(a.at(o))?.iter().map(|x| match agac::num(a.at(x)) { Some(v) => agac::real(v * s), None => x.clone() }).collect())) };
    let mut done = HashSet::new();
    let fresh: Vec<Vec<(&str, Object)>> = a.annots(p).iter().map(|(_, d)| {
        let mut out: Vec<(&str, Object)> = ["RD", "CL", "Vertices", "QuadPoints", "L", "Rect"].into_iter().filter_map(|k| Some((k, scaled(a, a.get(d, k))?))).collect();
        if let Some(l) = a.list(d, "InkList") { out.push(("InkList", Object::Array(l.iter().filter_map(|x| scaled(a, x)).collect()))) }
        out
    }).collect();
    let ids: Vec<Option<ObjectId>> = a.annots(p).iter().map(|x| x.0).collect();
    let mut i = 0;
    a.each_annot(p, |d| { if let Some(l) = fresh.get(i) && ids[i].is_none_or(|id| done.insert(id)) { for (k, v) in l { d.set(*k, v.clone()) } } i += 1 });
}
/// Sayfaları seçilen kâğıda sığdırır. İçerik kesilmez; kırpılıp gizlenmiş yerler yeni boşlukta ortaya çıkmaz.
pub fn resize(m: &'static Api, bytes: Vec<u8>, pages: &[usize], size: &str, margin: f64) -> R<Vec<u8>> {
    let mut a = Agac::load(m, &bytes)?;
    let list = a.pages();
    for &i in pages {
        let Some(&p) = list.get(i) else { return fail("Sayfa bulunamadı.") };
        let (b, v, turn) = (a.crop(p), a.seen(p), a.turn(p));
        let (mut tw, mut th) = paper(size);
        if v.0 > v.1 { (tw, th) = (th, tw) }
        let s = ((tw - 2.0 * margin) / v.0).min((th - 2.0 * margin) / v.1);
        if s.is_nan() || s <= 0.0 { return fail("Kenar boşluğu kâğıda sığmıyor.") }
        let (uw, uh) = if turn % 180 != 0 { (th, tw) } else { (tw, th) };
        scale_patterns(&mut a, p, s);
        let mut c = a.contents(p);
        if !c.is_empty() {
            c.insert(0, a.add(new_stream(obj([]), format!("q {0} 0 0 {0} 0 0 cm {1} {2} {3} {4} re W n q\n", n6(s), n(b.x), n(b.y), n(b.w), n(b.h)))));
            c.push(a.add(new_stream(obj([]), "\nQ Q")));
            a.page_mut(p).set("Contents", Object::Array(c));
        }
        scale_notes(&mut a, p, s);
        let (x, y) = (b.x * s - (uw - b.w * s) / 2.0, b.y * s - (uh - b.h * s) / 2.0);
        let d = a.page_mut(p);
        for k in ["TrimBox", "BleedBox", "ArtBox"] { d.remove(k.as_bytes()); }
        for k in ["MediaBox", "CropBox"] { d.set(k, nums(&[x, y, x + uw, y + uh])) }
    }
    a.finish(m)
}
fn n6(v: f64) -> String { format!("{v:.8}") }

/// Belgenin sayfaları, görünen hâlleriyle çizilmeye hazır. İçeriksiz sayfanın `art` değeri boştur.
struct Leaf { art: Option<ObjectId>, b: Kutu, turn: i32, w: f64, h: f64 }
fn leaves(a: &mut Agac) -> Vec<Leaf> {
    a.pages().into_iter().map(|p| {
        let (b, turn, (w, h)) = (a.crop(p), a.turn(p), a.seen(p));
        let art = (!a.contents(p).is_empty()).then(|| {
            let mut d = obj([("Type", agac::n("XObject")), ("Subtype", agac::n("Form")), ("BBox", nums(&[b.x, b.y, b.x + b.w, b.y + b.h])), ("Matrix", nums(&[1.0, 0.0, 0.0, 1.0, -b.x, -b.y]))]);
            if let Some(r) = agac::dict(a.inherited(p, "Resources")) { d.set("Resources", r.clone()) }
            let body = a.content(p);
            a.d.add_object(agac::packed(d, body))
        });
        Leaf { art, b, turn, w, h }
    }).collect()
}
/// (x, y) görünen sayfanın sol alt köşesidir.
fn place(l: &Leaf, x: f64, y: f64, s: f64, ops: &mut String, used: &mut Vec<ObjectId>) {
    let Some(id) = l.art else { return };
    let (w, h) = (l.b.w * s, l.b.h * s);
    let (x, y, c, k) = match l.turn { 90 => (x, y + w, 0.0, -1.0), 180 => (x + w, y + h, -1.0, 0.0), 270 => (x + h, y, 0.0, 1.0), _ => (x, y, 1.0, 0.0) };
    *ops += &format!("q {} {} {} {} {} {} cm /P{} Do Q\n", n6(c * s), n6(k * s), n6(-k * s), n6(c * s), n6(x), n6(y), id.0);
    if !used.contains(&id) { used.push(id) }
}
fn fit(l: &Leaf, x: f64, y: f64, w: f64, h: f64, ops: &mut String, used: &mut Vec<ObjectId>) { let s = (w / l.w).min(h / l.h); place(l, x + (w - l.w * s) / 2.0, y + (h - l.h * s) / 2.0, s, ops, used) }
/// Çizilen kâğıtlardan yeni belge; eskisinden yalnızca kullanılan nesneler kalır.
struct Kagit { w: f64, h: f64, ops: String, used: Vec<ObjectId> }
fn bind(mut a: Agac, sheets: Vec<Kagit>) -> Agac {
    let tree = a.d.new_object_id();
    let kids: Vec<Object> = sheets.into_iter().map(|s| {
        let c = a.add(agac::packed(obj([]), s.ops));
        let xs: lopdf::Dictionary = s.used.iter().map(|id| (format!("P{}", id.0).into_bytes(), Object::Reference(*id))).collect();
        a.add(obj([("Type", agac::n("Page")), ("Parent", Object::Reference(tree)), ("MediaBox", nums(&[0.0, 0.0, s.w, s.h])), ("Resources", obj([("XObject", xs.into())]).into()), ("Contents", c)]))
    }).collect();
    a.d.set_object(tree, obj([("Type", agac::n("Pages")), ("Count", Object::Integer(kids.len() as i64)), ("Kids", Object::Array(kids))]));
    let root = a.add(obj([("Type", agac::n("Catalog")), ("Pages", Object::Reference(tree))]));
    a.d.trailer = obj([("Root", root)]);
    a.d.prune_objects();
    a
}
pub fn one_page(m: &'static Api, bytes: Vec<u8>, gap: f64) -> R<Vec<u8>> {
    let mut a = Agac::load(m, &flat(m, bytes)?)?;
    let list = leaves(&mut a);
    let w = list.iter().map(|l| l.w).fold(0.0, f64::max);
    let h = list.iter().map(|l| l.h).sum::<f64>() + gap * (list.len() as f64 - 1.0);
    // PDF okuyucuların sayfa boyu sınırı 14400 puntodur.
    let s = (14_400.0 / w.max(h)).min(1.0);
    if s < 0.15 { return fail("Belge tek sayfaya sığmayacak kadar uzun. Önce belgeyi böl.") }
    let (mut k, mut y) = (Kagit { w: w * s, h: h * s, ops: String::new(), used: vec![] }, h);
    for l in &list { y -= l.h; place(l, (w - l.w) / 2.0 * s, y * s, s, &mut k.ops, &mut k.used); y -= gap }
    bind(a, vec![k]).finish(m)
}
/// Arkalı önlü basılıp ortadan katlanınca sırayla okunan düzen.
pub fn booklet(m: &'static Api, bytes: Vec<u8>, size: &str) -> R<Vec<u8>> {
    let mut a = Agac::load(m, &flat(m, bytes)?)?;
    let list = leaves(&mut a);
    let (h, w) = paper(size);
    let count = list.len().div_ceil(4) * 4;
    let sheets = (0..count / 2).map(|i| {
        let mut k = Kagit { w, h, ops: String::new(), used: vec![] };
        let pair = if i % 2 != 0 { [i, count - 1 - i] } else { [count - 1 - i, i] };
        for (side, q) in pair.into_iter().enumerate() { if let Some(l) = list.get(q) { fit(l, side as f64 * (w / 2.0) + 14.0, 14.0, w / 2.0 - 28.0, h - 28.0, &mut k.ops, &mut k.used) } }
        k
    }).collect();
    bind(a, sheets).finish(m)
}
/// Başka bir belgenin sayfalarını, hedef sayfaların boyunda katmanlara yerleştirir.
pub fn layer_from(m: &'static Api, bytes: Vec<u8>, sizes: &[Size]) -> R<Vec<u8>> {
    let mut a = Agac::load(m, &flat(m, bytes)?)?;
    let list = leaves(&mut a);
    let sheets = sizes.iter().enumerate().map(|(i, s)| { let mut k = Kagit { w: s.width, h: s.height, ops: String::new(), used: vec![] }; fit(&list[i.min(list.len() - 1)], 0.0, 0.0, s.width, s.height, &mut k.ops, &mut k.used); k }).collect();
    bind(a, sheets).save()
}

type Wash = (&'static str, [f64; 3]);
const GRAY: Wash = ("Color", [0.5; 3]);
const TURN: Wash = ("Difference", [1.0; 3]);
/// Renkleri, sayfanın üstüne konan karışım katmanlarıyla değiştirir; yazı yazı olarak kalır.
pub fn wash(sizes: &[Size], look: &str) -> Vec<u8> {
    match look {
        "invert" => coats(sizes, &[TURN]), "paper" => coats(sizes, &[("Multiply", [0.97, 0.93, 0.83])]),
        "night" => coats(sizes, &[GRAY, TURN, ("Screen", [0.11, 0.15, 0.14]), ("Multiply", [0.91, 0.91, 0.87])]),
        "contrast" => coats(sizes, &[GRAY, TURN, ("Multiply", [1.0, 0.92, 0.25])]), _ => coats(sizes, &[GRAY])
    }
}
pub fn white(sizes: &[Size]) -> Vec<u8> { coats(sizes, &[("Normal", [1.0; 3])]) }
fn coats(sizes: &[Size], list: &[Wash]) -> Vec<u8> {
    let mut b = Defter::new();
    let states: String = list.iter().enumerate().map(|(i, w)| format!("/G{i}<</Type/ExtGState/BM/{}>>", w.0)).collect();
    for s in sizes { b.page(s.width, s.height, format!("/ExtGState<<{states}>>"), &list.iter().enumerate().map(|(i, (_, [r, g, u]))| format!("/G{i} gs {r} {g} {u} rg 0 0 {} {} re f\n", n(s.width), n(s.height))).collect::<String>()) }
    b.file()
}

/// Yazısı, notu ve form alanı olmayan, üzerinde toz lekesinden büyük iz bulunmayan sayfalar. Silik imza ve soluk kutu da iz sayılır.
pub fn blank_pages(env: &Env, d: &Belge, strict: bool) -> R<Vec<usize>> {
    let mut out = vec![];
    for i in 0..d.page_count() {
        if i % 10 == 0 { env.page(i, i, d.page_count()) }
        if d.text(i)?.iter().all(|t| crate::duzen::trim(&t.text).is_empty()) && d.with_page(i, |p| Ok(unsafe { (d.m.FPDFPage_GetAnnotCount)(p) }))? == 0 && !marked(d, i, strict)? { out.push(i) }
    }
    Ok(out)
}
fn marked(d: &Belge, i: usize, strict: bool) -> R<bool> {
    let b = d.render(i, 0.6, View { printing: true, ..Default::default() })?;
    let (w, h) = (b.width as usize, b.height as usize);
    let light: Vec<i32> = b.data.chunks_exact(4).map(|p| round(p[0] as f64 * 0.3 + p[1] as f64 * 0.59 + p[2] as f64 * 0.11) as i32).collect();
    let mut count = [0u32; 256];
    for v in &light { count[*v as usize] += 1 }
    let most = *count.iter().max().unwrap();
    let ground = count.iter().position(|v| *v == most).unwrap() as i32;
    let mut on: Vec<bool> = light.iter().map(|v| (v - ground).abs() > if strict { 6 } else { 24 }).collect();
    let n = on.iter().filter(|v| **v).count();
    if strict || n as f64 / light.len() as f64 > 0.0015 { return Ok(n > 0) }
    // Bitişik noktaların kapladığı en uzun kenar; toz lekesi birkaç noktayı geçmez.
    let mut stack = vec![];
    for k in 0..on.len() {
        if !on[k] { continue }
        let (mut l, mut t, mut r, mut u) = (w, h, 0, 0);
        on[k] = false; stack.push(k);
        while let Some(q) = stack.pop() {
            let (x, y) = (q % w, q / w);
            l = l.min(x); r = r.max(x); t = t.min(y); u = u.max(y);
            for z in y.saturating_sub(1)..(y + 2).min(h) { for a in x.saturating_sub(1)..(x + 2).min(w) { if on[z * w + a] { on[z * w + a] = false; stack.push(z * w + a) } } }
        }
        if (r - l).max(u - t) >= 7 { return Ok(true) }
    }
    Ok(false)
}

pub fn drop_signatures(m: &'static Api, bytes: Vec<u8>) -> R<Vec<u8>> {
    let mut a = Agac::load(m, &bytes)?;
    fn signs(a: &Agac, d: &lopdf::Dictionary) -> bool {
        if !d.has(b"T") && a.name(d, "Subtype") != "Widget" { return false }
        let mut x = Some(d);
        for _ in 0..20 { let Some(d) = x else { break }; if d.has(b"FT") { return a.name(d, "FT") == "Sig" } x = a.dict(d, "Parent") }
        false
    }
    let gone: HashSet<ObjectId> = a.d.objects.iter().filter(|(_, o)| agac::dict(o).is_some_and(|d| signs(&a, d))).map(|(id, _)| *id).collect();
    let stay = |o: &Object| o.as_reference().map_or(true, |id| !gone.contains(&id));
    for p in a.pages() { a.keep_annots(p, |a, o| match o { Object::Dictionary(d) => !signs(a, d), o => stay(o) }) }
    let ids: Vec<ObjectId> = a.d.objects.iter().filter(|(id, o)| !gone.contains(id) && matches!(o, Object::Array(_))).map(|(id, _)| *id).collect();
    let lists: HashSet<ObjectId> = a.d.objects.values().filter_map(agac::dict).flat_map(|d| ["Kids", "Fields"].into_iter().filter_map(|k| d.get(k.as_bytes()).and_then(Object::as_reference).ok())).collect();
    for id in ids { if lists.contains(&id) && let Some(Object::Array(l)) = a.d.objects.get_mut(&id) { l.retain(stay) } }
    a.each_mut(|d| for k in ["Kids", "Fields"] { if let Ok(Object::Array(l)) = d.get_mut(k.as_bytes()) { l.retain(stay) } });
    for id in &gone { a.d.set_object(*id, lopdf::Dictionary::new()) }
    if let Some(f) = a.inner_mut(&agac::yol(["AcroForm"])) { f.remove(b"SigFlags"); }
    for k in ["Perms", "DSS"] { a.root_mut().remove(k.as_bytes()); }
    a.finish(m)
}
/// Resimlerin baytları da dosyadan çıkar; yerleri boş kalır.
pub fn drop_images(m: &'static Api, bytes: Vec<u8>) -> R<Counted> {
    let mut a = Agac::load(m, &bytes)?;
    for p in a.pages() { a.page_mut(p).remove(b"Thumb"); }
    let mut masks = HashSet::new();
    a.each(|d| for k in ["SMask", "Mask"] { if let Ok(Object::Reference(r)) = d.get(k.as_bytes()) { masks.insert(*r); } });
    let pics: Vec<ObjectId> = a.d.objects.iter().filter(|(_, o)| stream(o).is_some_and(|s| a.name(&s.dict, "Subtype") == "Image")).map(|(id, _)| *id).collect();
    let count = pics.iter().filter(|id| !masks.contains(id)).count();
    for id in pics { a.d.set_object(id, new_stream(obj([("Type", agac::n("XObject")), ("Subtype", agac::n("Form")), ("BBox", nums(&[0.0; 4]))]), vec![])) }
    Ok(Counted { bytes: Bytes(if count > 0 { a.finish(m)? } else { bytes }), count })
}
pub fn unlock_form(m: &'static Api, bytes: Vec<u8>) -> R<Counted> {
    let mut a = Agac::load(m, &bytes)?;
    let mut count = 0;
    a.each_mut(|d| {
        let widget = d.get(b"Subtype").and_then(Object::as_name).is_ok_and(|s| s == b"Widget");
        if !widget && !d.has(b"FT") { return }
        let mut drop = |k: &str, bits: i64| match d.get(k.as_bytes()).and_then(Object::as_i64) { Ok(v) if v & bits != 0 => { d.set(k, v & !bits); true } _ => false };
        let x = drop("Ff", 1);
        if (widget && drop("F", 64 | 128 | 512)) || x { count += 1 }
    });
    Ok(Counted { bytes: Bytes(if count > 0 { a.finish(m)? } else { bytes }), count })
}
#[derive(Serialize)]
pub struct Repaired { pub bytes: Bytes, pub pages: usize, pub way: &'static str }
/// Bozuk dosyayı yeniden kurar. Kurtarılamayan sayfalar sayılmaz, uydurulmaz.
pub fn repair(m: &'static Api, bytes: Vec<u8>) -> R<Repaired> {
    let start = bytes.windows(5).position(|w| w == b"%PDF-").unwrap_or(0);
    let body = &bytes[start..];
    let read = |b: Vec<u8>, way: &'static str| -> R<Repaired> { let d = open(m, b, "")?; for i in 0..d.page_count() { d.with_page(i, |_| Ok(()))? } Ok(Repaired { bytes: Bytes(d.save(false)?), pages: d.page_count(), way }) };
    match read(body.to_vec(), if start > 0 { "Dosyanın başındaki yabancı veri atıldı ve iç dizini yeniden yazıldı." } else { "İç dizini yeniden yazıldı." }) {
        Err(e) if e.code == Kind::Password => fail("Dosya parolalı. Önce parolasını kaldır."),
        Err(_) => {
            let Some(a) = Document::load_mem(body).ok().filter(|d| d.catalog().is_ok()).map(|d| Agac { d }).or_else(|| rescue(body)).filter(|a| !a.pages().is_empty()) else { return fail("Dosya onarılamadı. Dosyanın eski bir kopyası varsa onu dene.") };
            read(a.save()?, "Okunamayan parçalar atıldı, kalanlardan yeni dosya kuruldu.")
        }
        ok => ok
    }
}
/// Dizini kaybolmuş dosyadaki nesneleri tek tek toplar.
fn rescue(b: &[u8]) -> Option<Agac> {
    static HEAD: LazyLock<regex::bytes::Regex> = LazyLock::new(|| regex::bytes::Regex::new(r"(?-u)(?:^|[\r\n\s])(\d{1,8})\s+(\d{1,5})\s+obj\b").unwrap());
    let heads: Vec<(usize, u32, u16)> = HEAD.captures_iter(b).filter_map(|c| { let t = |i| std::str::from_utf8(c.get(i)?.as_bytes()).ok(); Some((c.get(1)?.start(), t(1)?.parse().ok()?, t(2)?.parse().ok()?)) }).collect();
    let mut d = Document::with_version("1.7");
    for (i, (at, id, gen_)) in heads.iter().enumerate() {
        // Her nesne kendi küçük dosyasında okunur; okunamayan atılır.
        let part = &b[*at..heads.get(i + 1).map_or(b.len(), |h| h.0)];
        let end = part.windows(6).rposition(|w| w == b"endobj").map_or(part.len(), |p| p + 6);
        let mut f = b"%PDF-1.7\n".to_vec();
        f.extend(&part[..end]);
        if end == part.len() { f.extend(b"\nendobj") }
        let x = f.len() + 1;
        f.extend(format!("\nxref\n0 1\n0000000000 65535 f \n{id} 1\n{:010} {gen_:05} n \ntrailer<</Size {}/Root {id} {gen_} R>>\nstartxref\n{x}\n%%EOF", 9, id + 1).bytes());
        if let Ok(mut one) = Document::load_mem(&f) && let Some(o) = one.objects.remove(&(*id, *gen_)) { d.objects.insert((*id, *gen_), o); d.max_id = d.max_id.max(*id) }
    }
    let root = d.objects.iter().find(|(_, o)| agac::dict(o).is_some_and(|d| d.get(b"Type").and_then(Object::as_name).is_ok_and(|n| n == b"Catalog"))).map(|x| *x.0)?;
    d.trailer.set("Root", Object::Reference(root));
    Some(Agac { d })
}

/// Belgenin ilk sayfasındaki en iri yazı; ad önerisi olur.
pub fn headline(d: &Belge) -> R<String> {
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}0-9]{3}").unwrap());
    static LAST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+\S*$").unwrap());
    let paras: Vec<(String, f64)> = layout(d, 0, false)?.blocks.iter().filter_map(|b| { let Block::Para(p) = b else { return None }; let t = named(&text_of(&p.spans), p.lines.iter().map(|l| text_of(&l.spans))); WORD.is_match(&t).then(|| (tidy(&t.split_whitespace().collect::<Vec<_>>().join(" ")).to_string(), p.lines.iter().map(|l| l.size).fold(0.0, f64::max))) }).collect();
    let top = paras.iter().map(|p| p.1).fold(0.0, f64::max);
    let all = paras.into_iter().find(|p| p.1 > top - 0.5).map(|p| p.0).unwrap_or_default();
    if len16(&all) <= 80 { return Ok(all) }
    let cut = crate::karsi::head(&all, 80);
    Ok(tidy(&LAST.replace(&cut, "")).into())
}
/// Çizgi yerine dizilmiş işaret satırları (`=====`) paragraftan çıkar.
fn named(whole: &str, lines: impl Iterator<Item = String>) -> String {
    let (good, bad): (Vec<String>, Vec<String>) = lines.partition(|l| l.contains(char::is_alphanumeric));
    if bad.is_empty() { whole.into() } else { good.join(" ") }
}
/// Baştaki ve sondaki noktalama atılır; eşi içeride duran ayraç kalır.
fn tidy(s: &str) -> &str {
    let out = |c: char| !c.is_alphanumeric();
    let (mut a, mut b) = (s.len() - s.trim_start_matches(out).len(), s.trim_end_matches(out).len());
    if a >= b { return "" }
    let mid = &s[a..b];
    for (open, close) in [('(', ')'), ('[', ']'), ('“', '”'), ('«', '»')] {
        let (x, y) = (mid.matches(open).count(), mid.matches(close).count());
        if x > y && s[b..].starts_with(close) { b += close.len_utf8() }
        if y > x && s[..a].ends_with(open) { a -= open.len_utf8() }
    }
    &s[a..b]
}

/// Aynı taramadaki ayrı fotoğrafları bulur.
pub fn split_photos(env: &Env, d: &Belge, pages: &[usize], base: &str) -> R<Vec<OutFile>> {
    let mut out: Vec<OutFile> = vec![];
    for (k, &i) in pages.iter().enumerate() {
        env.page(i, k, pages.len());
        let b = d.render(i, 200.0 / 72.0, View { printing: true, ..Default::default() })?;
        let w0 = b.width as usize;
        for [x, y, w, h] in photo_rects(w0, b.height as usize, &b.data) {
            let px: Vec<u8> = (y..y + h).flat_map(|r| &b.data[(r * w0 + x) * 4..(r * w0 + x + w) * 4]).copied().collect();
            out.push(OutFile { name: format!("{base}-foto-{}.png", out.len() + 1), bytes: Bytes(png(w, h, &px)) });
        }
    }
    Ok(out)
}
/// Zemin, sayfanın kenarındaki en yaygın renktir.
pub fn photo_rects(width: usize, height: usize, px: &[u8]) -> Vec<[usize; 4]> {
    const S: usize = 8;
    let (gw, gh) = (width / S, height / S);
    let mut edge: Vec<(u32, u32)> = vec![];
    let mut vote = |x: usize, y: usize| { let o = (y * width + x) * 4; let c = (px[o] as u32 >> 4) * 256 + (px[o + 1] as u32 >> 4) * 16 + (px[o + 2] as u32 >> 4); match edge.iter_mut().find(|e| e.0 == c) { Some(e) => e.1 += 1, None => edge.push((c, 1)) } };
    for x in (0..width).step_by(3) { vote(x, 2); vote(x, height - 3) }
    for y in (0..height).step_by(3) { vote(2, y); vote(width - 3, y) }
    edge.sort_by_key(|e| std::cmp::Reverse(e.1));
    let g = edge[0].0 as i32;
    let ground = [(g >> 8) * 17, ((g >> 4) & 15) * 17, (g & 15) * 17];
    let mut on = vec![0u8; gw * gh];
    for y in 0..gh { for x in 0..gw {
        let mut n = 0;
        for j in (0..S).step_by(2) { for i in (0..S).step_by(2) { let o = ((y * S + j) * width + x * S + i) * 4; if (0..3).map(|c| (px[o + c] as i32 - ground[c]).abs()).sum::<i32>() > 90 { n += 1 } } }
        on[y * gw + x] = (n >= 4) as u8;
    } }
    let mut out = vec![];
    for s in 0..on.len() {
        if on[s] != 1 { continue }
        let (mut l, mut r, mut t, mut u, mut n) = (gw, 0, gh, 0, 0);
        let mut todo = vec![s];
        on[s] = 2;
        while let Some(q) = todo.pop() {
            let (x, y) = (q % gw, q / gw);
            n += 1; l = l.min(x); r = r.max(x); t = t.min(y); u = u.max(y);
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1), (2, 0), (-2, 0), (0, 2), (0, -2i64)] { let (a, c) = (x as i64 + dx, y as i64 + dy); if a >= 0 && c >= 0 && (a as usize) < gw && (c as usize) < gh { let k = c as usize * gw + a as usize; if on[k] == 1 { on[k] = 2; todo.push(k) } } }
        }
        let (w, h) = (r - l + 1, u - t + 1);
        // Küçük lekeler ve seyrek yazı satırları fotoğraf sayılmaz.
        if w * S > 150 && h * S > 150 && n as f64 > (w * h) as f64 * 0.45 { out.push([l * S, t * S, (width - l * S).min(w * S), (height - t * S).min(h * S)]) }
    }
    out.sort_by_key(|r| (r[1], r[0]));
    out
}

const MONTHS: [&str; 12] = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];
fn date(ms: i64) -> String { use chrono::{Datelike, TimeZone, Timelike}; match chrono::Local.timestamp_millis_opt(ms).single() { Some(t) => format!("{} {} {} {:02}:{:02}", t.day(), MONTHS[t.month0() as usize], t.year(), t.hour(), t.minute()), None => String::new() } }
/// İlk görülme sırasını koruyan liste.
fn once(l: &mut Vec<String>, s: &str) { if !l.iter().any(|x| x == s) { l.push(s.into()) } }
pub fn full_info(env: &Env, bytes: Vec<u8>) -> R<Report> {
    static PART: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"pdfaid:part(?:>|=")\s*(\d)"#).unwrap());
    static HEAD: LazyLock<regex::bytes::Regex> = LazyLock::new(|| regex::bytes::Regex::new(r"(?-u)%PDF-(\d\.\d)").unwrap());
    let d = open(env.m, bytes.clone(), "")?;
    let (info, props) = (d.info(), d.properties());
    let a = Agac::load(env.m, &bytes)?;
    let pages = a.pages();
    let mut lines: Vec<Line> = vec![];
    let mut add = |k: &str, v: String, page: Option<i64>| if !v.is_empty() { lines.push(Line { text: format!("{k}: {v}"), page, state: None }) };
    let version = a.name(a.root(), "Version");
    add("PDF sürümü", if version.is_empty() { HEAD.captures(&bytes[..bytes.len().min(1024)]).map(|c| String::from_utf8_lossy(&c[1]).into_owned()).unwrap_or_default() } else { version }, None);
    add("Dosya boyutu", format!("{} KB", crate::isler::kb(bytes.len())), None);
    add("Sayfa sayısı", pages.len().to_string(), None);
    let mm = |v: f64| tr(v / 72.0 * 25.4, 0);
    let mut sizes: Vec<(String, usize, usize)> = vec![];
    for (i, p) in info.pages.iter().enumerate() { let k = format!("{} × {} mm", mm(p.width), mm(p.height)); match sizes.iter_mut().find(|s| s.0 == k) { Some(s) => s.1 += 1, None => sizes.push((k, 1, i)) } }
    for (k, c, i) in sizes { add("Sayfa ölçüsü", format!("{k} ({c} sayfa)"), Some(i as i64)) }
    for (k, v) in [("Başlık", props.title), ("Yazar", props.author), ("Konu", props.subject), ("Anahtar sözcükler", props.keywords), ("Hazırlayan program", props.creator), ("PDF üreten program", props.producer), ("Oluşturma", props.created.map(date).unwrap_or_default()), ("Değiştirme", props.modified.map(date).unwrap_or_default()), ("Dil", a.text(a.root(), "Lang"))] { add(k, v, None) }
    let (mut fonts, mut colors, mut spots, mut pics): (Vec<(String, bool)>, Vec<String>, Vec<String>, HashSet<*const lopdf::Dictionary>) = Default::default();
    let mut kinds: Vec<(&str, usize)> = vec![];
    for (i, p) in pages.iter().enumerate() {
        if i % 20 == 0 { env.page(i, i, pages.len()) }
        let u = tara::scan_page(&a, *p);
        for f in &u.fonts { let (name, inside) = tara::font_info(&a, f); match fonts.iter_mut().find(|x| x.0 == name) { Some(x) => x.1 = inside, None => fonts.push((name, inside)) } }
        for x in &u.images { pics.insert(*x as *const _); }
        for c in &u.colors { once(&mut colors, c) }
        for s in &u.spots { once(&mut spots, s) }
        for (_, n) in a.annots(*p) { let k = match a.name(n, "Subtype").as_str() { "Popup" => continue, "Link" => "Bağlantı", "Widget" => "Form alanı", _ => "Not ve işaret" }; match kinds.iter_mut().find(|x| x.0 == k) { Some(x) => x.1 += 1, None => kinds.push((k, 1)) } }
    }
    for (name, inside) in fonts { add("Yazı tipi", format!("{name}, {}", if inside { "gömülü" } else { "gömülü değil" }), None) }
    add("Resim", pics.len().to_string(), None);
    add("Renkler", colors.iter().map(|c| match c.as_str() { "rgb" => "RGB", "cmyk" => "CMYK", "gray" => "gri", "icc" => "profilli", _ => "profilli CMYK" }).collect::<Vec<_>>().join(", "), None);
    add("Özel renkler", spots.join(", "), None);
    for (k, c) in kinds { add(k, c.to_string(), None) }
    add("İmza", info.signatures.to_string(), None);
    add("Ekli dosya", info.attachments.len().to_string(), None);
    fn count(l: &[crate::belge::OutlineItem]) -> usize { l.iter().map(|o| 1 + count(&o.children)).sum() }
    add("Yer imi", count(&info.outline).to_string(), None);
    let mut js = false;
    a.each(|d| if a.name(d, "S") == "JavaScript" { js = true });
    let has = |v: bool| if v { "var" } else { "yok" }.to_string();
    add("JavaScript", has(js), None);
    add("Katmanlar", has(a.dict(a.root(), "OCProperties").is_some()), None);
    add("Erişilebilirlik etiketleri", has(a.dict(a.root(), "StructTreeRoot").is_some()), None);
    add("XFA formu", has(a.dict(a.root(), "AcroForm").is_some_and(|f| f.has(b"XFA"))), None);
    let xmp = stream(a.get(a.root(), "Metadata")).map(|s| String::from_utf8_lossy(&agac::decoded(s)).into_owned()).unwrap_or_default();
    add("PDF/A tanımı", PART.captures(&xmp).map_or("yok".into(), |c| format!("PDF/A-{}", &c[1])), None);
    let text = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
    Ok(Report { title: "Belgenin bütün bilgileri".into(), lines, text: Some(text) })
}
#[cfg(test)]
mod tests { use super::{named, tidy, tr};
    #[test] fn suggested_names_are_clean() {
        for (a, b) in [("===== Rapor =====", "Rapor"), ("Karar, ", "Karar"), ("Rapor (2024)", "Rapor (2024)"), ("(Taslak) Rapor:", "(Taslak) Rapor"), ("“Çığ” İ.", "“Çığ” İ"), ("=====", "")] { assert_eq!(tidy(a), b) }
        assert_eq!(named("==== Yıllık rapor", ["====", "Yıllık rapor"].map(String::from).into_iter()), "Yıllık rapor");
        assert_eq!(named("birleşik söz", ["birle-", "şik söz"].map(String::from).into_iter()), "birleşik söz");
    }
    #[test] fn turkish_numbers() { assert_eq!(tr(1234567.0, 0), "1.234.567"); assert_eq!(tr(1234.5, 2), "1.234,5"); assert_eq!(tr(0.125, 2), "0,13"); assert_eq!(tr(-3.0, 1), "-3") } }
