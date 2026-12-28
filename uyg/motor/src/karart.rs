//! Karartılan bilginin sayfa dışındaki kopyaları (form değeri, başlık, yer imi, etiket, XMP) ve temizlikte silinen gizli parçalar.
use crate::agac::{Agac, decoded, dict, list, name, new_stream, say, stream, text};
use crate::ara::{FindOptions, find_all};
use crate::belge::R;
use crate::isler::open;
use crate::pdfium::Api;
use crate::tel::{Area, Bytes, Edit};
use lopdf::{Dictionary, Object, ObjectId, Stream};
use regex::{Captures, Regex};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;

/// `done`: sayfa dışındaki kopyalar da silindi. `left`: silinemeyen kopya kaldı.
#[derive(Serialize)]
pub struct Karartilan { bytes: Bytes, done: bool, left: bool, locked: bool }
/// Alanları karartır. `words` verilirse o yazılar belge bilgilerinden, verilmezse alanlara değen form alanlarının değerleri de silinir.
/// Parolalı belge ağaç olarak yeniden yazılamadığı için yalnızca sayfaları karartılır; kalan kopya varsa bildirilir.
pub fn redact(m: &'static Api, bytes: Vec<u8>, password: &str, items: Vec<Area>, words: &[String]) -> R<Karartilan> {
    // Uzun olan önce: kısası uzununun içini silerse kalanı tanınmaz.
    let mut words = words.to_vec();
    words.sort_by_key(|w| std::cmp::Reverse(w.chars().count()));
    let words = &words[..];
    let locked = open(m, bytes.clone(), password)?.encrypted();
    let tree = if locked { open(m, bytes.clone(), password)?.protect("", "", 0) } else { Ok(bytes.clone()) }.and_then(|b| Agac::load(m, &b));
    let (mut bytes, mut done, mut left) = (bytes, false, true);
    if let Ok(mut a) = tree {
        (done, left) = if words.is_empty() { clear_fields(&mut a, &items) } else { let d = clear_words(&mut a, words); (d, holds(&a, words)) };
        if locked { left |= done; done = false } else if done { bytes = a.finish(m)? }
    }
    if !items.is_empty() { let d = open(m, bytes, password)?; d.edit(&Edit::Redact { items })?; bytes = d.save(false)? }
    Ok(Karartilan { bytes: Bytes(bytes), done, left, locked })
}

/// Alanlara değen form alanlarının değerini, varsayılanını ve görünümünü siler. Aynı alanın başka sayfalardaki kopyaları da boşalır.
fn clear_fields(a: &mut Agac, items: &[Area]) -> (bool, bool) {
    let (mut hit, mut left) = (HashSet::new(), false);
    for (i, p) in a.pages().into_iter().enumerate() { for (id, w) in a.annots(p) {
        if a.name(w, "Subtype") != "Widget" { continue }
        let [x, y, u, v] = a.numbers(w, "Rect")[..] else { continue };
        let b = a.seen_rect(p, (x, y), (u, v));
        if items.iter().any(|t| t.page == i && t.rect.x < b.x + b.w && b.x < t.rect.x + t.rect.w && t.rect.y < b.y + b.h && b.y < t.rect.y + t.rect.h) { match id { Some(id) => { hit.insert(id); } None => left = true } }
    } }
    for &id in &hit {
        // Değer üst alanda durabilir; aynı alanın öteki kutuları onun altındadır.
        let (mut up, mut field, mut kind) = (vec![id], None, String::new());
        loop {
            let Ok(d) = a.d.get_dictionary(up[up.len() - 1]) else { break };
            if kind.is_empty() { kind = a.name(d, "FT") }
            if field.is_none() && d.has(b"T") { field = Some(up.len() - 1) }
            match d.get(b"Parent").and_then(Object::as_reference) { Ok(p) if up.len() < 40 && !up.contains(&p) => up.push(p), _ => break }
        }
        let mut all = vec![up[field.unwrap_or(0)]];
        let mut i = 0;
        while i < all.len() { let kids: Vec<ObjectId> = a.d.get_dictionary(all[i]).ok().and_then(|d| a.list(d, "Kids")).into_iter().flatten().filter_map(|o| o.as_reference().ok()).collect(); for k in kids { if !all.contains(&k) { all.push(k) } } i += 1 }
        for id in up.into_iter().chain(all) { if let Ok(d) = a.d.get_dictionary_mut(id) {
            if kind != "Sig" { d.remove(b"V"); }
            for k in ["DV", "RV", "I"] { d.remove(k.as_bytes()); }
            if kind != "Btn" { d.remove(b"AP"); } else if d.has(b"AS") { d.set("AS", crate::agac::n("Off")) }
        } }
    }
    let tags = clear_tags(a, items);
    // XFA verisi aynı değerleri ikinci kez taşır.
    if !hit.is_empty() && let Some(f) = a.inner_mut(&crate::agac::yol(["AcroForm"])) { f.remove(b"XFA"); }
    (!hit.is_empty() || tags, left)
}
/// Etiketlerdeki yazı kopyasının kutunun altına düşüp düşmediği bilinemez; karartılan sayfayı gösteren ya da sayfası belli olmayanların hepsi silinir.
fn clear_tags(a: &mut Agac, items: &[Area]) -> bool {
    let pages = a.pages();
    let cut: HashSet<ObjectId> = items.iter().filter_map(|t| pages.get(t.page).copied()).collect();
    let is_tag = |d: &Dictionary| d.has(b"S") && d.has(b"P") && !d.has(b"Subtype");
    let hit: Vec<ObjectId> = a.d.objects.iter().filter(|(_, o)| dict(o).is_some_and(|d| {
        if !is_tag(d) || !TEXTS.iter().any(|k| d.has(k)) { return false }
        let mut at = d;
        for _ in 0..40 {
            if let Ok(p) = at.get(b"Pg").and_then(Object::as_reference) { return cut.contains(&p) }
            match a.dict(at, "P") { Some(up) if is_tag(up) => at = up, _ => break }
        }
        true
    })).map(|(id, _)| *id).collect();
    for id in &hit { if let Ok(d) = a.d.get_dictionary_mut(*id) { for k in TEXTS { d.remove(k); } } }
    !hit.is_empty()
}
const TEXTS: [&[u8]; 3] = [b"ActualText", b"Alt", b"E"];

const EXACT: FindOptions = FindOptions { match_case: false, accents: true, word: false, near: false };
const MASK: &str = "███";
fn swap(s: &str, words: &[String]) -> Option<String> {
    let mut t: Vec<u16> = s.encode_utf16().collect();
    let mut hit = false;
    for w in words { for r in find_all(&t, w, &EXACT, usize::MAX).into_iter().rev().flatten() { hit = true; t.splice(r.0..r.1, MASK.encode_utf16()); } }
    hit.then(|| String::from_utf16_lossy(&t))
}
fn has(s: &str, words: &[String]) -> bool { words.iter().any(|w| !find_all(&s.encode_utf16().collect::<Vec<_>>(), w, &EXACT, 1).is_empty()) }
/// İçinde kullanıcının yazısı bulunmayan değerler: tarihler, dil ve yazı tipi bilgileri.
const PLAIN: [&str; 8] = ["CreationDate", "ModDate", "M", "Lang", "Registry", "Ordering", "DA", "Panose"];

/// Yazıları belge bilgilerinden, yer imlerinden, etiketlerden ve XMP'den siler.
fn clear_words(a: &mut Agac, words: &[String]) -> bool {
    let info = a.d.trailer.get(b"Info").and_then(Object::as_reference).ok();
    let mut done = false;
    let mut far = HashSet::new();
    let mut fix = |d: &mut Dictionary, keys: Option<&[&str]>| for (k, v) in d.iter_mut() {
        let k = String::from_utf8_lossy(k);
        if keys.map_or(PLAIN.contains(&&*k), |l| !l.contains(&&*k)) { continue }
        match v { Object::Reference(id) => { far.insert(*id); } Object::String(..) => if let Some(s) = swap(&text(v), words) { *v = say(&s); done = true }, _ => {} }
    };
    if let Some(d) = info.and_then(|id| a.d.get_dictionary_mut(id).ok()) { fix(d, None) }
    if let Ok(Object::Dictionary(d)) = a.d.trailer.get_mut(b"Info") { fix(d, None) }
    a.each_mut(|d| {
        fix(d, Some(&["Title", "ActualText", "Alt", "E"]));
        if d.has(b"S") && d.has(b"P") && !d.has(b"Subtype") { fix(d, Some(&["T"])) }
    });
    for id in far { if let Some(o @ Object::String(..)) = a.d.objects.get_mut(&id) && let Some(s) = swap(&text(o), words) { *o = say(&s); done = true } }
    let bad: HashSet<ObjectId> = a.d.objects.iter().filter(|(_, o)| stream(o).is_some_and(|s| s.dict.get(b"Type").is_ok_and(|t| name(t) == "Metadata") && xmp_has(s, words))).map(|(id, _)| *id).collect();
    if bad.is_empty() { return done }
    // Belge bilgisinden gelen değerler yenilenir. Yazı başka bir yerde de geçiyorsa üst verinin tamamı çıkarılır.
    if let Some(id) = a.root().get(b"Metadata").and_then(Object::as_reference).ok().filter(|id| bad.contains(id)) {
        let info = a.dict(&a.d.trailer, "Info");
        let now: BTreeMap<String, String> = ["Title", "Author", "Subject", "Keywords"].map(|k| (k.to_string(), info.map_or(String::new(), |d| a.text(d, k)))).into();
        let old = stream(&a.d.objects[&id]).unwrap();
        let mut head = old.dict.clone();
        for k in ["Filter", "DecodeParms", "Length", "DL"] { head.remove(k.as_bytes()); }
        if let Some(s) = std::str::from_utf8(&decoded(old)).ok().and_then(|x| crate::ustveri::patch(x, &now)).map(|x| new_stream(head, x)).filter(|s| !xmp_has(s, words)) { a.d.objects.insert(id, Object::Stream(s)); }
    }
    let bad: HashSet<ObjectId> = bad.into_iter().filter(|id| stream(&a.d.objects[id]).is_some_and(|s| xmp_has(s, words))).collect();
    a.each_mut(|d| if d.get(b"Metadata").and_then(Object::as_reference).is_ok_and(|id| bad.contains(&id)) { d.remove(b"Metadata"); });
    // Sahipsiz kalan üst veri sonraki denetimde sayılmasın.
    for id in bad { a.d.objects.remove(&id); }
    true
}
/// XMP'de etiket adları, ad alanları ve tarihler dışında geçen yazı.
fn xmp_has(s: &Stream, words: &[String]) -> bool {
    static SKIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"xmlns(?::[\w.-]+)?\s*=\s*(?:"[^"]*"|'[^']*')|\b\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?"#).unwrap());
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());
    static VALUE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""([^"]*)"|'([^']*)'"#).unwrap());
    let b = decoded(s);
    let t = match b.get(..2) { Some([0xfe, 0xff]) => String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()), Some([0xff, 0xfe]) => String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()), _ => String::from_utf8_lossy(&b).into_owned() };
    let t = SKIP.replace_all(&t, "");
    let t = TAG.replace_all(&t, |c: &Captures| VALUE.captures_iter(&c[0]).map(|v| format!("\n{}\n", v.get(1).or(v.get(2)).map_or("", |m| m.as_str()))).collect::<String>());
    has(&["&lt;<", "&gt;>", "&quot;\"", "&apos;'", "&amp;&"].iter().fold(t.into_owned(), |t, e| t.replace(&e[..e.len() - 1], &e[e.len() - 1..])), words)
}
/// Yazı belgenin başka bir yerinde (form değeri, not, ek adı, XFA) duruyor mu.
fn holds(a: &Agac, words: &[String]) -> bool {
    fn go(o: &Object, words: &[String]) -> bool { match o {
        Object::String(..) => has(&text(o), words), Object::Array(l) => l.iter().any(|o| go(o, words)),
        Object::Dictionary(d) => inside(d, words), Object::Stream(s) => inside(&s.dict, words), _ => false
    } }
    fn inside(d: &Dictionary, words: &[String]) -> bool { d.iter().any(|(k, v)| !PLAIN.contains(&&*String::from_utf8_lossy(k)) && go(v, words)) }
    if a.d.objects.values().any(|o| go(o, words)) { return true }
    let xfa = a.dict(a.root(), "AcroForm").map_or(&Object::Null, |f| a.get(f, "XFA"));
    std::iter::once(xfa).chain(list(xfa).into_iter().flatten().map(|o| a.at(o))).filter_map(stream).any(|s| has(&String::from_utf8_lossy(&decoded(s)), words))
}

const RISKY: [&str; 4] = ["JavaScript", "Launch", "SubmitForm", "ImportData"];
/// Betikleri ve kendiliğinden çalışan işlemleri siler; `Next` zincirinde yalnızca zararsız olanlar kalır.
pub fn drop_actions(a: &mut Agac) {
    let bad: HashSet<ObjectId> = a.d.objects.iter().filter(|(_, o)| dict(o).is_some_and(|d| RISKY.contains(&&*a.name(d, "S")))).map(|(id, _)| *id).collect();
    let names: HashSet<ObjectId> = a.d.objects.iter().filter(|(_, o)| RISKY.contains(&&*name(o))).map(|(id, _)| *id).collect();
    let risky = |o: &Object| match o { Object::Reference(id) => bad.contains(id), Object::Dictionary(d) => match d.get(b"S") { Ok(Object::Reference(id)) => names.contains(id), Ok(s) => RISKY.contains(&&*name(s)), _ => false }, _ => false };
    let lists: HashMap<ObjectId, Vec<Object>> = a.d.objects.iter().filter_map(|(id, o)| list(o).filter(|l| l.iter().any(risky)).map(|l| (*id, l.clone()))).collect();
    if let Some(d) = a.inner_mut(&crate::agac::yol(["Names"])) { d.remove(b"JavaScript"); }
    if !a.get(a.root(), "OpenAction").is_null() && a.list(a.root(), "OpenAction").is_none() { a.root_mut().remove(b"OpenAction"); }
    a.each_mut(|d| {
        // `JS` anahtarı, medya oynatan eylemlerde de bulunabilir.
        for k in ["AA", "JS"] { d.remove(k.as_bytes()); }
        if d.get(b"A").is_ok_and(risky) { d.remove(b"A"); }
        let next = match d.get(b"Next") { Ok(Object::Array(l)) => Some(l), Ok(Object::Reference(id)) => lists.get(id), _ => None };
        if let Some(l) = next { let l: Vec<Object> = l.iter().filter(|o| !risky(o)).cloned().collect(); if l.is_empty() { d.remove(b"Next"); } else { d.set("Next", l) } }
        else if d.get(b"Next").is_ok_and(risky) { d.remove(b"Next"); }
    });
}
/// JPEG'lerin içindeki çekim yeri, aygıt ve düzenleme bilgilerini (APP1, APP13) çıkarır; görüntü yeniden sıkıştırılmaz.
pub fn clean_photos(a: &mut Agac) {
    for o in a.d.objects.values_mut() { if let Object::Stream(s) = o {
        let last = match s.dict.get(b"Filter") { Ok(Object::Array(l)) if l.len() == 1 => &l[0], Ok(o) => o, _ => continue };
        if name(last) == "DCTDecode" && let Some(b) = bare_jpeg(&s.content) { s.set_content(b) }
    } }
}
fn bare_jpeg(b: &[u8]) -> Option<Vec<u8>> {
    if !b.starts_with(&[0xff, 0xd8]) { return None }
    let (mut out, mut i) = (b[..2].to_vec(), 2);
    // Görüntü verisi başlayana kadar her bölüm, uzunluğuyla birlikte yazılıdır.
    while let Some(&[0xff, kind, h, l]) = b.get(i..i + 4) {
        if kind == 0xff { i += 1; continue }
        if kind == 0xda { break }
        let end = i + 2 + u16::from_be_bytes([h, l]) as usize;
        let part = b.get(i..end)?;
        if ![0xe1, 0xed].contains(&kind) { out.extend(part) }
        i = end;
    }
    out.extend(&b[i..]);
    (out.len() < b.len()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agac::{n, nums, obj};
    use lopdf::Document;
    fn words(l: &[&str]) -> Vec<String> { l.iter().map(|s| s.to_string()).collect() }
    /// Tek sayfalı belge; `f` nesneleri ekler, sayfanın notlarını ve katalogun anahtarlarını verir.
    fn doc(f: impl FnOnce(&mut Agac) -> (Vec<Object>, Dictionary)) -> Agac {
        let mut a = Agac { d: Document::with_version("1.7") };
        let (notes, more) = f(&mut a);
        let page = a.add(obj([("Type", n("Page")), ("MediaBox", nums(&[0.0, 0.0, 200.0, 300.0])), ("Annots", notes.into())]));
        let pages = a.add(obj([("Type", n("Pages")), ("Kids", vec![page].into()), ("Count", 1.into())]));
        let mut root = obj([("Type", n("Catalog")), ("Pages", pages)]);
        root.extend(&more);
        let root = a.add(root);
        a.d.trailer.set("Root", root);
        a
    }
    #[test] fn covered_field_loses_every_copy_of_its_value() {
        let mut a = doc(|a| {
            let g = a.d.new_object_id();
            let look = || Object::from(obj([("N", say("Gizli"))]));
            let w: Vec<Object> = [10.0, 200.0].map(|y| a.add(obj([("Subtype", n("Widget")), ("Parent", g.into()), ("Rect", nums(&[10.0, y, 90.0, y + 20.0])), ("AP", look())]))).into();
            a.d.set_object(g, obj([("T", say("ad")), ("FT", n("Tx")), ("V", say("Gizli")), ("DV", say("Gizli")), ("Kids", w.clone().into())]));
            let other = a.add(obj([("Subtype", n("Widget")), ("T", say("il")), ("FT", n("Tx")), ("V", say("Kalan")), ("Rect", nums(&[120.0, 10.0, 180.0, 30.0]))]));
            (vec![w[0].clone(), w[1].clone(), other.clone()], obj([("AcroForm", obj([("Fields", vec![g.into(), other].into()), ("XFA", say("Gizli"))]).into())]))
        });
        let r = |x, y| Area { page: 0, rect: crate::belge::Rect { x, y, w: 20.0, h: 10.0 } };
        assert_eq!(clear_fields(&mut a, &[r(95.0, 275.0)]), (false, false));
        assert_eq!(clear_fields(&mut a, &[r(50.0, 275.0)]), (true, false));
        assert!(!holds(&a, &words(&["gizli"])) && holds(&a, &words(&["kalan"])));
    }
    #[test] fn covered_page_loses_its_tag_texts() {
        let mut a = doc(|_| (vec![], Dictionary::new()));
        let (page, other) = (a.pages()[0], a.d.new_object_id());
        let tag = |a: &mut Agac, pg: ObjectId| a.add(obj([("S", n("Span")), ("P", Object::Null), ("Pg", pg.into()), ("ActualText", say("Gizli"))]));
        let (x, y) = (tag(&mut a, page), tag(&mut a, other));
        let child = a.add(obj([("S", n("Span")), ("P", x.clone()), ("Alt", say("Gizli"))]));
        assert!(clear_tags(&mut a, &[Area { page: 0, rect: crate::belge::Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 } }]));
        assert_eq!([&x, &y, &child].map(|o| dict(a.at(o)).is_some_and(|d| d.has(b"ActualText") || d.has(b"Alt"))), [false, true, false]);
    }
    #[test] fn hidden_copies_of_a_word_are_masked() {
        let xmp = |x: &str| new_stream(obj([("Type", n("Metadata"))]), format!("<x xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><rdf:RDF><rdf:Description><dc:title>Ali &amp; Şule</dc:title>{x}</rdf:Description></rdf:RDF></x>"));
        let make = |x: &str| doc(|a| {
            let title = a.add(say("ALİ & ŞULE dosyası"));
            let info = a.add(obj([("Title", title), ("CreationDate", say("D:20260101"))]));
            a.d.trailer.set("Info", info);
            let (meta, mark, tag) = (a.add(xmp(x)), a.add(obj([("Title", say("Bölüm: ali & şule"))])), a.add(obj([("S", n("P")), ("P", Object::Null), ("T", say("Ali & Şule")), ("ActualText", say("Ali & Şule")), ("Alt", say("x"))])));
            (vec![], obj([("Metadata", meta), ("Outlines", mark), ("StructTreeRoot", tag)]))
        });
        let w = words(&["Ali & Şule", "2026"]);
        let mut a = make("");
        assert!(holds(&a, &w) && clear_words(&mut a, &w) && !holds(&a, &w));
        assert_eq!((a.text(a.dict(&a.d.trailer, "Info").unwrap(), "Title"), a.text(a.dict(a.root(), "Outlines").unwrap(), "Title")), ("███ dosyası".into(), "Bölüm: ███".into()));
        assert!(String::from_utf8(decoded(stream(a.get(a.root(), "Metadata")).unwrap())).unwrap().contains("███ dosyası"));
        assert_eq!(a.text(a.dict(&a.d.trailer, "Info").unwrap(), "CreationDate"), "D:20260101");
        // Bilinmeyen bir yerinde de geçiyorsa üst veri bütünüyle gider; etiket adı olan sözcük ona dokunmaz.
        let mut a = make("<dc:source>ali &amp; şule</dc:source>");
        assert!(clear_words(&mut a, &w) && a.get(a.root(), "Metadata").is_null());
        assert!(!clear_words(&mut make(""), &words(&["description"])));
    }
    #[test] fn scripts_leave_the_whole_action_chain() {
        let js = || obj([("S", n("JavaScript")), ("JS", say("kod"))]);
        let mut a = doc(|a| {
            let uri = |next: Object| obj([("S", n("URI")), ("Next", next)]);
            let (far, kind) = (a.add(js()), a.add(n("JavaScript")));
            let shared = a.add(vec![far.clone(), obj([("S", n("GoTo"))]).into()]);
            let odd = obj([("S", kind), ("JS", say("kod"))]);
            let deep = uri(vec![uri(vec![js().into()].into()).into(), far].into());
            (vec![obj([("A", deep.into())]).into(), obj([("A", uri(shared).into())]).into(), obj([("A", uri(odd.into()).into())]).into(), obj([("A", js().into())]).into()], obj([("OpenAction", js().into())]))
        });
        drop_actions(&mut a);
        let (mut codes, mut kept) = (0, vec![]);
        for l in a.annots(a.pages()[0]) { let mut d = a.dict(l.1, "A"); while let Some(x) = d { kept.push(a.name(x, "S")); d = a.list(x, "Next").and_then(|l| dict(a.at(&l[0]))) } }
        a.each(|d| codes += d.has(b"JS") as usize);
        assert_eq!((kept.join(" "), codes, a.root().has(b"OpenAction")), ("URI URI URI GoTo URI".into(), 0, false));
    }
    #[test] fn jpeg_loses_only_its_notes() {
        let part = |k: u8, t: &[u8]| [&[0xff, k, 0, t.len() as u8 + 2], t].concat();
        let (head, tail) = ([vec![0xff, 0xd8], part(0xe0, b"JFIF")].concat(), [part(0xee, b"Adobe"), part(0xda, b"s"), vec![0xff, 0xe1, 0, 3, 9, 0xff, 0xd9]].concat());
        assert_eq!(bare_jpeg(&[&head[..], &part(0xe1, b"Exif yer"), &part(0xed, b"IPTC"), &tail].concat()), Some([&head[..], &tail].concat()));
        assert_eq!(bare_jpeg(&[&head[..], &tail].concat()), None);
        assert_eq!(bare_jpeg(&[0xff, 0xd8, 0xff, 0xe1, 9, 9]), None);
    }
}
