//! Notları ve form verisini belgenin dışına (FDF, XFDF, CSV, JSON) yazar ve geri okur. Biçimler: ISO 32000-1 12.7.7, ISO 19444-1.
use crate::agac::{Agac, ascii, dict, list, n, name, num, nums, obj, real, say, text};
use crate::belge::{R, fail, round};
use crate::duzen::trim;
use crate::isler::open;
use crate::pdfium::Api;
use crate::tel::{Bytes, Edit};
use lopdf::{Dictionary, Document, Object, ObjectId};
use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

const TAGS: [(&str, &str); 14] = [("Text", "text"), ("Highlight", "highlight"), ("Underline", "underline"), ("Squiggly", "squiggly"), ("StrikeOut", "strikeout"), ("Ink", "ink"), ("Line", "line"), ("Square", "square"), ("Circle", "circle"), ("Polygon", "polygon"), ("PolyLine", "polyline"), ("FreeText", "freetext"), ("Stamp", "stamp"), ("Caret", "caret")];
const FLAGS: [&str; 10] = ["invisible", "hidden", "print", "nozoom", "norotate", "noview", "readonly", "locked", "togglenoview", "lockedcontents"];
fn tag(kind: &str) -> Option<&'static str> { TAGS.iter().find(|t| t.0 == kind).map(|t| t.1) }
macro_rules! re { ($n:ident, $s:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); } }

/// Yazı ya da ad.
fn str_of(o: &Object) -> String { if matches!(o, Object::Name(_)) { name(o) } else { text(o) } }
fn st(a: &Agac, d: &Dictionary, k: &str) -> String { str_of(a.get(d, k)) }
fn numbers(a: &Agac, d: &Dictionary, k: &str) -> Vec<f64> { a.list(d, k).map_or(vec![], |l| l.iter().filter_map(|o| num(a.at(o))).collect()) }
fn short(x: f64) -> String { crate::aktar::js(round(x * 1000.0) / 1000.0) }

struct Found { page: usize, id: ObjectId }
fn annots(a: &mut Agac) -> Vec<Found> {
    let mut out = vec![];
    for (page, p) in a.pages().into_iter().enumerate() {
        let Some(mut l) = a.list(a.page(p), "Annots").cloned() else { continue };
        let mut moved = false;
        for o in &mut l {
            if !dict(a.at(o)).is_some_and(|d| tag(&a.name(d, "Subtype")).is_some()) { continue }
            if o.as_reference().is_err() { *o = a.add(o.clone()); moved = true }
            out.push(Found { page, id: o.as_reference().unwrap() });
        }
        if moved { a.page_mut(p).set("Annots", Object::Array(l)) }
    }
    out
}
fn at<'a>(a: &'a Agac, f: &Found) -> &'a Dictionary { a.d.get_dictionary(f.id).expect("not") }
/// Nesneyi, bağlı olduklarıyla birlikte başka belgeye taşır.
pub fn copy(from: &Document, to: &mut Document, o: &Object, map: &mut HashMap<ObjectId, ObjectId>) -> Object {
    let each = |d: &Dictionary, to: &mut Document, map: &mut _| d.iter().map(|(k, v)| (k.clone(), copy(from, to, v, map))).collect::<Dictionary>();
    match o {
        Object::Reference(id) => {
            if let Some(n) = map.get(id) { return Object::Reference(*n) }
            let fresh = to.new_object_id();
            map.insert(*id, fresh);
            let v = from.get_object(*id).map_or(Object::Null, |v| copy(from, to, v, map));
            to.set_object(fresh, v);
            Object::Reference(fresh)
        }
        Object::Array(l) => Object::Array(l.iter().map(|v| copy(from, to, v, map)).collect()),
        Object::Dictionary(d) => each(d, to, map).into(),
        Object::Stream(s) => { let mut s = s.clone(); s.dict = each(&s.dict, to, map); s.into() }
        o => o.clone()
    }
}
#[derive(Serialize)]
pub struct Yazilan { pub bytes: Bytes, pub count: usize }
pub fn export_notes(m: &'static Api, bytes: &[u8], format: &str, file: &str) -> R<Yazilan> {
    let mut a = Agac::load(m, bytes)?;
    let list = annots(&mut a);
    if list.is_empty() { return fail("Bu belgede dışa aktarılacak not yok.") }
    // Yanıtların bağlandığı notun adı olmalı.
    for (i, f) in list.iter().enumerate() { if st(&a, at(&a, f), "NM").is_empty() { a.d.get_dictionary_mut(f.id).unwrap().set("NM", say(&format!("medpdf-not-{}", i + 1))) } }
    let count = list.len();
    Ok(Yazilan { bytes: Bytes(if format == "fdf" { fdf(a, &list, file)? } else { xfdf(&a, &list, file).into_bytes() }), count })
}
const LINKS: [&str; 6] = ["P", "Popup", "A", "AA", "StructParent", "OC"];
fn fdf(mut a: Agac, list: &[Found], file: &str) -> R<Vec<u8>> {
    let known: HashSet<ObjectId> = list.iter().map(|f| f.id).collect();
    for f in list {
        let d = a.d.get_dictionary_mut(f.id).unwrap();
        for k in LINKS { d.remove(k.as_bytes()); }
        if !d.get(b"IRT").and_then(Object::as_reference).is_ok_and(|r| known.contains(&r)) { d.remove(b"IRT"); }
        d.set("Page", f.page as i64);
    }
    let (mut out, mut map) = (Document::with_version("1.7"), HashMap::new());
    let refs = list.iter().map(|f| copy(&a.d, &mut out, &Object::Reference(f.id), &mut map)).collect();
    seal(out, obj([("F", say(file)), ("Annots", Object::Array(refs))]))
}
fn seal(mut d: Document, body: Dictionary) -> R<Vec<u8>> {
    let root = d.add_object(obj([("FDF", body.into())]));
    d.trailer.set("Root", Object::Reference(root));
    let mut b = vec![];
    if d.save_to(&mut b).is_err() { return fail("Dosya oluşturulamadı.") }
    b[..8].copy_from_slice(b"%FDF-1.2");
    Ok(b)
}
fn fdf_at(b: &[u8]) -> Option<usize> { b[..b.len().min(1024)].windows(5).position(|w| w == b"%FDF-") }
/// Dosyanın gövde sözlüğüyle birlikte nesneleri.
fn parse_fdf(data: &[u8]) -> R<(Agac, Dictionary)> {
    let Some(at) = fdf_at(data) else { return fail("Bu dosya bir FDF dosyası değil.") };
    let mut b = data.to_vec();
    b[at..at + 5].copy_from_slice(b"%PDF-");
    let body = Document::load_mem(&b).ok().and_then(|d| { let a = Agac { d }; let root = dict(a.at(a.d.trailer.get(b"Root").ok()?))?; let f = a.dict(root, "FDF")?.clone(); Some((a, f)) });
    body.map_or_else(|| fail("Bu FDF dosyası okunamadı."), Ok)
}

// --- XML

#[derive(Default, Debug)]
pub struct Xml { pub tag: String, pub attrs: HashMap<String, String>, pub kids: Vec<Xml>, pub text: String }
fn unescape(s: &str) -> String {
    re!(E, r"(?i)&(#x[0-9a-f]+|#[0-9]+|[A-Za-z0-9_]+);");
    E.replace_all(s, |m: &regex::Captures| { let e = &m[1]; match e.strip_prefix('#') {
        None => match e { "amp" => "&", "lt" => "<", "gt" => ">", "quot" => "\"", "apos" => "'", _ => &m[0] }.to_string(),
        Some(c) => (if let Some(h) = c.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16) } else { c.parse() }).ok().filter(|c| *c > 0).and_then(char::from_u32).map_or(String::new(), String::from)
    } }).into_owned()
}
/// Yalnızca öge, öznitelik ve yazı okur. Dış varlık (DTD) hiç çözülmez.
pub fn parse_xml(s: &str) -> R<Xml> {
    re!(TOKEN, r#"(?s)<!--.*?-->|<!\[CDATA\[(.*?)\]\]>|<[?!][^>]*>|<(/)\s*[^\s>]+\s*>|<([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(/?)>|([^<]+)"#);
    re!(ATTR, r#"([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')"#);
    let mut stack = vec![Xml::default()];
    let close = |stack: &mut Vec<Xml>| { let x = stack.pop().unwrap(); stack.last_mut().unwrap().kids.push(x) };
    for t in TOKEN.captures_iter(s) {
        if let Some(c) = t.get(1) { stack.last_mut().unwrap().text += c.as_str() }
        else if t.get(2).is_some() { if stack.len() > 1 { close(&mut stack) } }
        else if let Some(g) = t.get(3) {
            let attrs = ATTR.captures_iter(&t[4]).map(|a| (a[1].to_lowercase(), unescape(a.get(2).or(a.get(3)).map_or("", |v| v.as_str())))).collect();
            let node = Xml { tag: g.as_str().rsplit(':').next().unwrap().to_lowercase(), attrs, ..Default::default() };
            if t[5].is_empty() { if stack.len() > 200 { return fail("Dosya okunamadı.") } stack.push(node) } else { stack.last_mut().unwrap().kids.push(node) }
        } else if let Some(x) = t.get(6) { stack.last_mut().unwrap().text += &unescape(x.as_str()) }
    }
    while stack.len() > 1 { close(&mut stack) }
    Ok(stack.pop().unwrap())
}
impl Xml {
    fn child(&self, tag: &str) -> Option<&Xml> { self.kids.iter().find(|k| k.tag == tag) }
    fn attr(&self, k: &str) -> &str { self.attrs.get(k).map_or("", |v| v) }
    fn flat(&self) -> String { self.text.clone() + &self.kids.iter().map(|k| k.flat() + if k.tag == "p" { "\n" } else { "" }).collect::<String>() }
}
fn esc(s: &str) -> String { crate::aktar::esc(s).replace("\r\n", "\n").replace(['\r', '\n'], "&#10;") }
fn wrap(inner: &str, file: &str) -> String { format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n{inner}<f href=\"{}\"/>\n</xfdf>\n", esc(file)) }

// --- XFDF

fn hex(c: &[f64]) -> String {
    let c = match c.len() { 1 => vec![c[0]; 3], 4 => (0..3).map(|i| (1.0 - c[i]) * (1.0 - c[3])).collect(), _ => c.to_vec() };
    format!("#{}", c.iter().map(|v| format!("{:02x}", round(v.clamp(0.0, 1.0) * 255.0) as u8)).collect::<String>())
}
fn joined(v: &[f64]) -> String { v.iter().map(|x| short(*x)).collect::<Vec<_>>().join(",") }
fn pairs(v: &[f64]) -> String { v.chunks_exact(2).map(joined).collect::<Vec<_>>().join(";") }
fn xfdf(a: &Agac, found: &[Found], file: &str) -> String {
    let known: HashSet<ObjectId> = found.iter().map(|f| f.id).collect();
    let rows: Vec<String> = found.iter().map(|f| {
        let d = at(a, f);
        let kind = a.name(d, "Subtype");
        let v = |k: &str| numbers(a, d, k);
        let one = |k: &str| a.num(d, k);
        let mut attrs: Vec<(&str, String)> = vec![("page", f.page.to_string()), ("rect", joined(&v("Rect"))), ("name", st(a, d, "NM")), ("title", st(a, d, "T")), ("subject", st(a, d, "Subj")), ("date", st(a, d, "M")), ("creationdate", st(a, d, "CreationDate")),
            ("flags", FLAGS.iter().enumerate().filter(|(i, _)| one("F").unwrap_or(0.0) as i64 & 1 << i != 0).map(|x| *x.1).collect::<Vec<_>>().join(",")), ("icon", st(a, d, "Name")), ("IT", st(a, d, "IT"))];
        for (k, key) in [("color", "C"), ("interior-color", "IC")] { let c = v(key); if !c.is_empty() { attrs.push((k, hex(&c))) } }
        if let Some(c) = one("CA") { attrs.push(("opacity", short(c))) }
        if let Some(w) = a.dict(d, "BS").and_then(|b| a.num(b, "W")) { attrs.push(("width", short(w))) }
        if let Some(b) = a.dict(d, "BE") && st(a, b, "S") == "C" { attrs.push(("style", "cloudy".into())); attrs.push(("intensity", short(a.num(b, "I").unwrap_or(1.0)))) }
        if let Ok(to) = d.get(b"IRT").and_then(Object::as_reference) && known.contains(&to) { attrs.push(("inreplyto", st(a, a.d.get_dictionary(to).unwrap(), "NM"))); attrs.push(("replyType", if st(a, d, "RT") == "Group" { "group" } else { "reply" }.into())) }
        for (k, key) in [("coords", "QuadPoints"), ("fringe", "RD"), ("callout", "CL")] { attrs.push((k, joined(&v(key)))) }
        let l = v("L");
        if kind == "Line" && l.len() == 4 { attrs.push(("start", joined(&l[..2]))); attrs.push(("end", joined(&l[2..]))) }
        if let Some([h, t]) = a.list(d, "LE").map(Vec::as_slice) { attrs.push(("head", name(a.at(h)))); attrs.push(("tail", name(a.at(t)))) }
        let part = |t: &str, s: String| if s.is_empty() { s } else { format!("<{t}>{s}</{t}>") };
        let mut inner = part("contents", esc(&st(a, d, "Contents")));
        if kind == "FreeText" { inner += &part("defaultappearance", esc(&st(a, d, "DA"))) }
        inner += &part("vertices", pairs(&v("Vertices")));
        if let Some(ink) = a.list(d, "InkList") { inner += &format!("<inklist>{}</inklist>", ink.iter().filter_map(|g| list(a.at(g))).map(|g| format!("<gesture>{}</gesture>", pairs(&g.iter().filter_map(|x| num(a.at(x))).collect::<Vec<_>>()))).collect::<String>()) }
        let t = tag(&kind).unwrap();
        format!("<{t}{}>{inner}</{t}>", attrs.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| format!(" {k}=\"{}\"", esc(v))).collect::<String>())
    }).collect();
    wrap(&format!("<annots>\n{}\n</annots>\n", rows.join("\n")), file)
}
fn values(s: &str) -> Vec<f64> { s.split(|c: char| c == ',' || c == ';' || crate::ara::blank(c)).filter_map(|x| x.parse().ok()).filter(|x: &f64| x.is_finite()).collect() }
fn rgb(s: &str) -> Vec<f64> {
    let h = s.strip_prefix('#').unwrap_or(s);
    if h.len() != 6 || !h.bytes().all(|c| c.is_ascii_hexdigit()) { return vec![] }
    (0..3).map(|i| round(u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap() as f64 / 255.0 * 10000.0) / 10000.0).collect()
}
/// Not, sayfası ve adı. Yanıtın kime bağlandığı ada bakılarak sonra bulunur.
struct Read { page: f64, name: String, dict: Dictionary, to: String }
fn from_xfdf(s: &str) -> R<Vec<Read>> {
    let all = parse_xml(s)?;
    let Some(root) = all.child("xfdf") else { return fail("Bu dosya bir XFDF dosyası değil.") };
    Ok(root.child("annots").map_or(&[][..], |a| &a.kids).iter().filter_map(|x| {
        let kind = TAGS.iter().find(|t| t.1 == x.tag)?.0;
        let rect = values(x.attr("rect"));
        if rect.len() != 4 { return None }
        let mut d = obj([("Type", n("Annot")), ("Subtype", n(kind)), ("Rect", nums(&rect))]);
        for (k, v) in [("NM", "name"), ("T", "title"), ("Subj", "subject"), ("M", "date"), ("CreationDate", "creationdate")] { if !x.attr(v).is_empty() { d.set(k, say(x.attr(v))) } }
        for (k, v) in [("Name", "icon"), ("IT", "it")] { let v = x.attr(v); if !v.is_empty() && v.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.#-".contains(&c)) { d.set(k, n(v)) } }
        let flags = x.attrs.get("flags").map_or("print", |v| v).split(',').filter_map(|k| FLAGS.iter().position(|f| *f == k)).fold(0i64, |f, i| f | 1 << i);
        d.set("F", flags);
        for (k, v) in [("C", rgb(x.attr("color"))), ("IC", rgb(x.attr("interior-color"))), ("QuadPoints", values(x.attr("coords"))), ("RD", values(x.attr("fringe"))), ("CL", values(x.attr("callout"))),
            ("L", if kind == "Line" { [values(x.attr("start")), values(x.attr("end"))].concat() } else { vec![] }), ("Vertices", values(x.child("vertices").map_or("", |v| &v.text)))] { if !v.is_empty() { d.set(k, nums(&v)) } }
        if !x.attr("head").is_empty() || !x.attr("tail").is_empty() { d.set("LE", Object::Array(["head", "tail"].iter().map(|k| n(&x.attrs.get(*k).map_or("None", |v| v).chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<String>())).collect())) }
        let one = |k: &str| x.attr(k).trim().parse::<f64>().ok();
        if let Some(v) = one("opacity") && (0.0..=1.0).contains(&v) { d.set("CA", real(v)) }
        if let Some(v) = one("width") && (0.0..100.0).contains(&v) { d.set("BS", obj([("W", real(v)), ("S", n("S"))])) }
        if x.attr("style") == "cloudy" { d.set("BE", obj([("S", n("C")), ("I", real(one("intensity").filter(|v| *v != 0.0).unwrap_or(1.0)))])) }
        if let Some(i) = x.child("inklist") { let g: Vec<Object> = i.kids.iter().map(|g| values(&g.text)).filter(|g| g.len() >= 4).map(|g| nums(&g)).collect(); if !g.is_empty() { d.set("InkList", Object::Array(g)) } }
        let body = x.child("contents").map(|c| c.text.clone()).or_else(|| x.child("contents-richtext").map(|c| trim(&c.flat()).into())).unwrap_or_default();
        if !body.is_empty() { d.set("Contents", say(&body)) }
        if kind == "FreeText" { d.set("DA", ascii(&x.child("defaultappearance").map_or("0 0 0 rg /Helv 12 Tf", |v| &v.text).replace(['(', ')', '\\'], ""))) }
        if x.attr("replytype") == "group" { d.set("RT", n("Group")) }
        Some(Read { page: one("page").unwrap_or(if x.attrs.get("page").is_some_and(|p| p.trim().is_empty()) { 0.0 } else { f64::NAN }), name: x.attr("name").into(), dict: d, to: x.attr("inreplyto").into() })
    }).collect())
}
fn from_fdf(data: &[u8], a: &mut Agac) -> R<Vec<Read>> {
    let (f, body) = parse_fdf(data)?;
    let mut map = HashMap::new();
    Ok(f.list(&body, "Annots").into_iter().flatten().filter_map(|o| dict(f.at(o))).filter(|d| tag(&f.name(d, "Subtype")).is_some()).map(|d| {
        let to = f.dict(d, "IRT").map_or(String::new(), |t| st(&f, t, "NM"));
        // Dosyadaki eylemler alınmaz; not yalnızca nottur.
        let mut own = d.clone();
        for k in LINKS.iter().chain(&["IRT", "Page"]) { own.remove(k.as_bytes()); }
        let Object::Dictionary(dict) = copy(&f.d, &mut a.d, &own.into(), &mut map) else { unreachable!() };
        Read { page: f.num(d, "Page").unwrap_or(0.0), name: st(&f, d, "NM"), dict, to }
    }).collect())
}
#[derive(Serialize)]
pub struct Eklenen { pub bytes: Bytes, pub added: usize, pub skipped: usize }
pub fn import_notes(m: &'static Api, bytes: &[u8], data: &[u8]) -> R<Eklenen> {
    let mut a = Agac::load(m, bytes)?;
    let read = if fdf_at(data).is_some() { from_fdf(data, &mut a)? } else { from_xfdf(&text_file(data))? };
    let pages = a.pages();
    let mut names: HashMap<String, ObjectId> = annots(&mut a).iter().map(|f| (st(&a, at(&a, f), "NM"), f.id)).collect();
    let had: HashSet<String> = names.keys().cloned().collect();
    let all = read.len();
    let mut made: Vec<(ObjectId, String)> = vec![];
    for mut r in read {
        if r.page.fract() != 0.0 || !(r.page >= 0.0 && r.page < pages.len() as f64) || !r.name.is_empty() && had.contains(&r.name) { continue }
        let p = pages[r.page as usize];
        r.dict.set("P", Object::Reference(p));
        let id = a.d.add_object(r.dict);
        if !r.name.is_empty() { names.insert(r.name, id); }
        let mut l = a.list(a.page(p), "Annots").cloned().unwrap_or_default();
        l.push(Object::Reference(id));
        a.page_mut(p).set("Annots", Object::Array(l));
        made.push((id, r.to));
    }
    if made.is_empty() { return fail(if all > 0 { "Dosyadaki notlar bu belgede zaten var ya da sayfaları bu belgede yok." } else { "Bu dosyada not yok." }) }
    for (id, to) in &made { if let Some(t) = names.get(to).filter(|_| !to.is_empty()) { a.d.get_dictionary_mut(*id).unwrap().set("IRT", Object::Reference(*t)) } }
    let d = open(m, a.finish(m)?, "")?;
    d.edit(&Edit::Dress)?;
    Ok(Eklenen { bytes: Bytes(d.save(false)?), added: made.len(), skipped: all - made.len() })
}

// --- form verisi

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum Deger { One(String), Many(Vec<String>) }
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Alan { pub name: String, pub value: Deger }
fn text_file(b: &[u8]) -> String {
    let t = if b.starts_with(&[0xff, 0xfe]) { String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { String::from_utf8_lossy(b).into_owned() };
    t.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(t)
}
fn value_of(a: &Agac, d: &Dictionary) -> Option<Deger> { match a.get(d, "V") { Object::Array(l) => Some(Deger::Many(l.iter().map(|o| text(a.at(o))).collect())), o @ (Object::String(..) | Object::Name(_)) => Some(Deger::One(str_of(o))), _ => None } }
/// Düğmenin okunur değeri `Opt` dizisindedir; `V` yalnızca iç adıdır. İki düğme aynı değeri taşıyorsa ayırt edilebilsin diye iç ad kalır.
fn choice(a: &Agac, f: &Dictionary) -> Option<Deger> {
    let v = Some(st(a, f, "V")).filter(|v| !v.is_empty() && v != "Off")?;
    let opt: Vec<String> = a.list(f, "Opt")?.iter().map(|o| text(a.at(o))).collect();
    if opt.iter().collect::<HashSet<_>>().len() < opt.len() { return None }
    let kids: Vec<&Dictionary> = a.list(f, "Kids").map_or(vec![f], |l| l.iter().filter_map(|o| dict(a.at(o))).collect());
    let at = kids.iter().position(|k| a.dict(k, "AP").and_then(|p| a.dict(p, "N")).is_some_and(|n| n.has(v.as_bytes()))).or_else(|| v.parse().ok())?;
    opt.get(at).filter(|s| !s.is_empty()).cloned().map(Deger::One)
}
fn dotted(before: &str, own: &str) -> String { [before, own].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join(".") }
/// Form ağacını gezer; adlar üst alanların adıyla birleşir.
fn walk(a: &Agac, kids: &[Object], before: &str, kind: &str, depth: usize, out: &mut Vec<Alan>) {
    if depth >= 30 { return }
    for f in kids.iter().filter_map(|o| dict(a.at(o))) {
        let own = st(a, f, "T");
        let name = dotted(before, &own);
        let ft = Some(st(a, f, "FT")).filter(|s| !s.is_empty()).unwrap_or(kind.into());
        let inner = a.list(f, "Kids");
        let last = || inner.is_none_or(|l| !l.first().and_then(|o| dict(a.at(o))).is_some_and(|d| d.has(b"T")));
        if !own.is_empty() && ["", "Tx", "Btn", "Ch"].contains(&ft.as_str()) && (f.has(b"V") || last()) && !(ft == "Btn" && a.num(f, "Ff").unwrap_or(0.0) as i64 & 1 << 16 != 0) { out.push(Alan { name: name.clone(), value: (ft == "Btn").then(|| choice(a, f)).flatten().or_else(|| value_of(a, f)).unwrap_or(Deger::One(if ft == "Btn" { "Off" } else { "" }.into())) }) }
        if let Some(l) = inner { walk(a, l, &name, &ft, depth + 1, out) }
    }
}
pub fn form_values(m: &'static Api, bytes: &[u8]) -> R<Vec<Alan>> {
    let a = Agac::load(m, bytes)?;
    let mut out = vec![];
    if let Some(l) = a.dict(a.root(), "AcroForm").and_then(|f| a.list(f, "Fields")) { walk(&a, l, "", "", 0, &mut out) }
    Ok(out)
}
fn risky(s: &str) -> bool { s.starts_with(['=', '+', '-', '@', '\t']) }
fn cell(s: &str) -> String {
    if !s.contains([';', '"', '\n', '\r']) && !risky(s) { return s.into() }
    let plain = { let t = s.strip_prefix(['+', '-']).unwrap_or(s); !t.is_empty() && t.bytes().all(|c| c.is_ascii_digit() || c == b'.' || c == b',') };
    format!("\"{}\"", if risky(s) && !plain { format!("'{s}") } else { s.into() }.replace('"', "\"\""))
}
pub fn export_form(m: &'static Api, bytes: &[u8], format: &str, file: &str) -> R<Yazilan> {
    let list = form_values(m, bytes)?;
    if list.is_empty() { return fail("Bu belgede form alanı yok.") }
    let count = list.len();
    let many = |v: &Deger| match v { Deger::One(s) => vec![s.clone()], Deger::Many(l) => l.clone() };
    let out = match format {
        "json" => { let mut o = Map::new(); for f in &list { o.insert(f.name.clone(), serde_json::to_value(&f.value).unwrap()); } serde_json::to_vec_pretty(&Value::Object(o)).unwrap() }
        "csv" => { let row = |f: &dyn Fn(&Alan) -> String| list.iter().map(|x| cell(&f(x))).collect::<Vec<_>>().join(";"); format!("\u{feff}{}\r\n{}\r\n", row(&|f| f.name.clone()), row(&|f| many(&f.value).join("\n"))).into_bytes() }
        "xfdf" => wrap(&format!("<fields>\n{}\n</fields>\n", list.iter().map(|f| format!("<field name=\"{}\">{}</field>", esc(&f.name), many(&f.value).iter().map(|v| format!("<value>{}</value>", esc(v))).collect::<String>())).collect::<Vec<_>>().join("\n")), file).into_bytes(),
        _ => seal(Document::with_version("1.7"), obj([("F", say(file)), ("Fields", Object::Array(list.iter().map(|f| obj([("T", say(&f.name)), ("V", match &f.value { Deger::One(s) => say(s), Deger::Many(l) => Object::Array(l.iter().map(|s| say(s)).collect()) })]).into()).collect()))]))?
    };
    Ok(Yazilan { bytes: Bytes(out), count })
}
pub fn parse_csv(s: &str) -> Vec<Vec<String>> {
    let first = s.lines().next().unwrap_or("");
    let sep = ['\t', ','].into_iter().fold(';', |a, b| if first.matches(b).count() > first.matches(a).count() { b } else { a });
    let (mut rows, mut row, mut c) = (vec![], vec![], s.chars().peekable());
    while c.peek().is_some() {
        let mut v = String::new();
        if c.peek() == Some(&'"') { c.next(); while let Some(x) = c.next() { if x == '"' { if c.peek() == Some(&'"') { c.next(); v.push('"') } else { break } } else { v.push(x) } } }
        while let Some(x) = c.peek() { if *x == sep || *x == '\r' || *x == '\n' { break } v.push(*x); c.next(); }
        row.push(v);
        match c.next() { Some(x) if x == sep => { if c.peek().is_none() { row.push(String::new()) } } x => { if x == Some('\r') && c.peek() == Some(&'\n') { c.next(); } rows.push(std::mem::take(&mut row)) } }
    }
    if !row.is_empty() { rows.push(row) }
    rows.retain(|r: &Vec<String>| r.iter().any(|x| !x.is_empty()));
    rows
}
/// JS'in `String(v)` çıktısı.
fn plain(v: &Value) -> String { match v { Value::String(s) => s.clone(), Value::Null => "null".into(), Value::Number(n) => n.as_f64().map_or(n.to_string(), crate::aktar::js), Value::Object(_) => "[object Object]".into(), Value::Array(l) => l.iter().map(|x| if x.is_null() { String::new() } else { plain(x) }).collect::<Vec<_>>().join(","), v => v.to_string() } }
/// Form verisi dosyasındaki ad ve değerler. CSV'de ilk satır adlar, `row` okunacak satırdır.
pub fn read_form(data: &[u8], ext: &str, row: usize) -> R<Vec<Alan>> {
    let mut out = vec![];
    if fdf_at(data).is_some() {
        let (a, body) = parse_fdf(data)?;
        if let Some(l) = a.list(&body, "Fields") { walk(&a, l, "", "", 0, &mut out) }
        return Ok(out)
    }
    let s = text_file(data);
    if ext == "json" {
        let Ok(Value::Object(o)) = serde_json::from_str(&s) else { return fail("JSON dosyasında alan adı ve değer çiftleri bekleniyor.") };
        return Ok(o.iter().map(|(name, v)| Alan { name: name.clone(), value: match v { Value::Array(l) => Deger::Many(l.iter().map(plain).collect()), Value::Null => Deger::One(String::new()), v => Deger::One(plain(v)) } }).collect())
    }
    if ext == "csv" || ext == "txt" {
        let rows = parse_csv(&s);
        let Some(own) = rows.get(row) else { return fail("Dosyada bu satır yok.") };
        return Ok(rows[0].iter().enumerate().map(|(i, name)| { let v = own.get(i).map_or("", |v| v); Alan { name: name.clone(), value: Deger::One(v.strip_prefix('\'').filter(|x| risky(x)).unwrap_or(v).into()) } }).collect())
    }
    let all = parse_xml(&s)?;
    let Some(root) = all.child("xfdf") else { return fail("Bu dosya form verisi olarak okunamadı.") };
    fn go(x: &Xml, before: &str, out: &mut Vec<Alan>) {
        for f in x.kids.iter().filter(|f| f.tag == "field") {
            let name = dotted(before, f.attr("name"));
            let mut v: Vec<String> = f.kids.iter().filter(|k| k.tag == "value").map(|k| k.text.clone()).collect();
            if !v.is_empty() { out.push(Alan { name: name.clone(), value: if v.len() > 1 { Deger::Many(v) } else { Deger::One(v.remove(0)) } }) }
            go(f, &name, out);
        }
    }
    if let Some(f) = root.child("fields") { go(f, "", &mut out) }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn csv_cells() { assert_eq!(parse_csv("a;b\r\n\"x;\"\"y\"\"\";2\r\n"), [["a", "b"], ["x;\"y\"", "2"]]); assert_eq!(parse_csv("a,b\n1,"), [["a", "b"], ["1", ""]]) }
    #[test] fn xml_is_read_without_entities() { let x = parse_xml("<!DOCTYPE a [<!ENTITY e SYSTEM \"file:///c:/x\">]><x:A b='1&amp;2'>&e;<c/>ş&#x131;</x:A>").unwrap(); assert_eq!((x.kids[0].tag.as_str(), x.kids[0].attr("b"), x.kids[0].text.as_str(), x.kids[0].kids.len()), ("a", "1&2", "&e;şı", 1)) }
    #[test] fn hand_written_fdf_is_read() {
        let f = b"%FDF-1.2\n1 0 obj\n<</FDF<</Fields[<</T(ad)/V(Ali)>><</T(grup)/Kids[<</T(x)/V/Yes>>]>>]>>>>\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n";
        assert_eq!(read_form(f, "fdf", 1).unwrap(), [Alan { name: "ad".into(), value: Deger::One("Ali".into()) }, Alan { name: "grup.x".into(), value: Deger::One("Yes".into()) }]);
    }
}
