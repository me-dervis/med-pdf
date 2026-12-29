//! PDF nesne ağacı: PDFium'un açık işlevleriyle yapılamayan okuma ve değişiklikler için.
use crate::belge::{Belge, R, Rect, fail};
use crate::pdfium::Api;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use std::collections::HashSet;
use std::sync::Arc;

static NULL: Object = Object::Null;
pub struct Agac { pub d: Document }
/// PDF kutusu; köşesi sol alttadır.
#[derive(Clone, Copy, Debug)]
pub struct Kutu { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }

pub fn name(o: &Object) -> String { o.as_name().map(|n| String::from_utf8_lossy(n).into_owned()).unwrap_or_default() }
pub fn text(o: &Object) -> String { if matches!(o, Object::String(..)) { lopdf::decode_text_string(o).unwrap_or_default() } else { String::new() } }
/// Dosyada yazdığı gibi okunan sayı.
pub fn num(o: &Object) -> Option<f64> { match o { Object::Integer(i) => Some(*i as f64), Object::Real(r) => Some(*r), _ => None } }
pub fn dict(o: &Object) -> Option<&Dictionary> { if let Object::Dictionary(d) = o { Some(d) } else { None } }
pub fn stream(o: &Object) -> Option<&Stream> { if let Object::Stream(s) = o { Some(s) } else { None } }
pub fn list(o: &Object) -> Option<&Vec<Object>> { if let Object::Array(a) = o { Some(a) } else { None } }
pub fn n(s: &str) -> Object { Object::Name(s.as_bytes().to_vec()) }
/// Tam sayılar tam, ötekiler ondalıklı yazılır.
pub fn real(v: f64) -> Object { if v.fract() == 0.0 && v.abs() < 1e9 { Object::Integer(v as i64) } else { Object::Real(v) } }
pub fn nums(v: &[f64]) -> Object { Object::Array(v.iter().map(|x| real(*x)).collect()) }
/// Her harfi taşıyan yazı değeri.
pub fn say(s: &str) -> Object { Object::String([0xfe, 0xff].into_iter().chain(s.encode_utf16().flat_map(u16::to_be_bytes)).collect(), StringFormat::Hexadecimal) }
pub fn ascii(s: &str) -> Object { Object::String(s.as_bytes().to_vec(), StringFormat::Literal) }
pub fn is_true(o: &Object) -> bool { matches!(o, Object::Boolean(true)) }
/// `{ anahtar: değer }`
pub fn obj<const N: usize>(v: [(&str, Object); N]) -> Dictionary { v.into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect() }
pub fn new_stream(d: Dictionary, data: impl Into<Vec<u8>>) -> Stream { Stream::new(d, data.into()) }
/// Sıkıştırılmış akış.
pub fn packed(d: Dictionary, data: impl Into<Vec<u8>>) -> Stream { let mut s = Stream::new(d, data.into()); let _ = s.compress(); s }
pub fn decoded(s: &Stream) -> Vec<u8> { s.get_plain_content_with_limit(1 << 30).unwrap_or_default() }

fn visit<'a>(o: &'a Object, f: &mut impl FnMut(&'a Dictionary)) {
    match o { Object::Dictionary(d) => { f(d); for (_, v) in d.iter() { visit(v, f) } } Object::Stream(s) => { f(&s.dict); for (_, v) in s.dict.iter() { visit(v, f) } } Object::Array(a) => for v in a { visit(v, f) }, _ => {} }
}
fn visit_mut(o: &mut Object, f: &mut impl FnMut(&mut Dictionary)) {
    match o { Object::Dictionary(d) => { f(d); for (_, v) in d.iter_mut() { visit_mut(v, f) } } Object::Stream(s) => { f(&mut s.dict); for (_, v) in s.dict.iter_mut() { visit_mut(v, f) } } Object::Array(a) => for v in a { visit_mut(v, f) }, _ => {} }
}
fn whole(b: &[u8]) -> Option<Document> { Document::load_mem(b).ok().filter(|d| d.catalog().is_ok()) }

impl Agac {
    /// Belgeyi açar; dosya bozuksa önce PDFium'a düzelttirir.
    pub fn load(m: &'static Api, bytes: &[u8]) -> R<Agac> {
        let b = Belge::open(m, Arc::new(bytes.to_vec()), "").map_err(|mut e| { if e.code == crate::belge::Kind::Password { e.message = "Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.".into() } e })?;
        if b.encrypted() { return fail("Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.") }
        if let Some(d) = whole(bytes) { let a = Agac { d }; if a.pages().len() == b.page_count() { return Ok(a) } }
        match whole(&b.save(false)?) { Some(d) => Ok(Agac { d }), None => fail("Belgenin yapısı okunamadı.") }
    }
    pub fn save(mut self) -> R<Vec<u8>> { let mut out = vec![]; if self.d.save_to(&mut out).is_err() { return fail("PDF oluşturulamadı.") } Ok(out) }
    /// Sahipsiz nesneler dosyada kalmasın diye PDFium ile yeniden yazılır.
    pub fn finish(self, m: &'static Api) -> R<Vec<u8>> { let b = self.save()?; Belge::open(m, Arc::new(b), "")?.save(false) }

    pub fn at<'a>(&'a self, o: &'a Object) -> &'a Object { self.d.dereference(o).map_or(&NULL, |x| x.1) }
    pub fn get<'a>(&'a self, d: &'a Dictionary, k: &str) -> &'a Object { d.get(k.as_bytes()).map_or(&NULL, |o| self.at(o)) }
    pub fn dict<'a>(&'a self, d: &'a Dictionary, k: &str) -> Option<&'a Dictionary> { dict(self.get(d, k)) }
    pub fn list<'a>(&'a self, d: &'a Dictionary, k: &str) -> Option<&'a Vec<Object>> { list(self.get(d, k)) }
    pub fn name(&self, d: &Dictionary, k: &str) -> String { name(self.get(d, k)) }
    pub fn text(&self, d: &Dictionary, k: &str) -> String { text(self.get(d, k)) }
    pub fn num(&self, d: &Dictionary, k: &str) -> Option<f64> { num(self.get(d, k)) }
    /// Dizideki sayılar; sayı olmayanlar NaN'dır.
    pub fn numbers(&self, d: &Dictionary, k: &str) -> Vec<f64> { self.list(d, k).map_or(vec![], |a| a.iter().map(|o| num(self.at(o)).unwrap_or(f64::NAN)).collect()) }

    pub fn root(&self) -> &Dictionary { self.d.catalog().expect("katalog") }
    pub fn root_mut(&mut self) -> &mut Dictionary { self.d.catalog_mut().expect("katalog") }
    /// Yoldaki sözlüğü değiştirmek üzere verir; aradaki başvurular izlenir.
    pub fn inner_mut(&mut self, at: &Yol) -> Option<&mut Dictionary> {
        let mut id = match at.start { Some(id) => id, None => self.d.trailer.get(b"Root").ok()?.as_reference().ok()? };
        let mut keys: Vec<&str> = vec![];
        let mut o = self.d.objects.get(&id)?;
        for k in &at.keys {
            o = match o { Object::Dictionary(d) => d, Object::Stream(s) => &s.dict, _ => return None }.get(k.as_bytes()).ok()?;
            keys.push(k);
            if let (Some(to), v) = self.d.dereference(o).ok()? { id = to; o = v; keys.clear() }
        }
        let mut o = self.d.objects.get_mut(&id)?;
        for k in keys { o = match o { Object::Dictionary(d) => d, Object::Stream(s) => &mut s.dict, _ => return None }.get_mut(k.as_bytes()).ok()? }
        match o { Object::Dictionary(d) => Some(d), Object::Stream(s) => Some(&mut s.dict), _ => None }
    }
    pub fn pages(&self) -> Vec<ObjectId> {
        let (mut out, mut seen) = (vec![], HashSet::new());
        let mut stack: Vec<ObjectId> = self.root().get(b"Pages").and_then(Object::as_reference).into_iter().collect();
        while let Some(id) = stack.pop() {
            if !seen.insert(id) { continue }
            let Ok(d) = self.d.get_dictionary(id) else { continue };
            match self.list(d, "Kids") { Some(k) if self.name(d, "Type") != "Page" => stack.extend(k.iter().rev().filter_map(|o| o.as_reference().ok())), _ => if self.name(d, "Type") != "Pages" { out.push(id) } }
        }
        out
    }
    pub fn page(&self, id: ObjectId) -> &Dictionary { self.d.get_dictionary(id).expect("sayfa") }
    pub fn page_mut(&mut self, id: ObjectId) -> &mut Dictionary { self.d.get_dictionary_mut(id).expect("sayfa") }
    /// Sayfada yoksa üst düğümlerden gelen değer.
    pub fn inherited(&self, page: ObjectId, k: &str) -> &Object {
        let mut d = self.page(page);
        for _ in 0..40 { let v = self.get(d, k); if !v.is_null() { return v } match self.dict(d, "Parent") { Some(p) => d = p, None => break } }
        &NULL
    }
    fn boxed(&self, o: &Object) -> Option<Kutu> {
        let v: Vec<f64> = list(o)?.iter().filter_map(|x| num(self.at(x))).collect();
        let [a, b, c, d] = v[..] else { return None };
        Some(Kutu { x: a.min(c), y: b.min(d), w: (c - a).abs(), h: (d - b).abs() })
    }
    pub fn crop(&self, p: ObjectId) -> Kutu { self.boxed(self.inherited(p, "CropBox")).or_else(|| self.boxed(self.inherited(p, "MediaBox"))).unwrap_or(Kutu { x: 0.0, y: 0.0, w: 612.0, h: 792.0 }) }
    /// Sayfanın bütünü; kırpmadan önceki hâli.
    pub fn sheet(&self, p: ObjectId) -> Kutu { self.boxed(self.inherited(p, "MediaBox")).unwrap_or(Kutu { x: 0.0, y: 0.0, w: 612.0, h: 792.0 }) }
    pub fn box_of(&self, p: ObjectId, k: &str) -> Kutu { self.boxed(self.get(self.page(p), k)).unwrap_or_else(|| self.crop(p)) }
    pub fn turn(&self, p: ObjectId) -> i32 { (num(self.inherited(p, "Rotate")).unwrap_or(0.0) as i32).rem_euclid(360) }
    /// Görünen sayfanın eni ve boyu.
    pub fn seen(&self, p: ObjectId) -> (f64, f64) { let b = self.crop(p); if self.turn(p) % 180 != 0 { (b.h, b.w) } else { (b.w, b.h) } }
    /// Notlar; dolaylı olanların numarasıyla.
    pub fn annots(&self, p: ObjectId) -> Vec<(Option<ObjectId>, &Dictionary)> { self.list(self.page(p), "Annots").map_or(vec![], |a| a.iter().filter_map(|o| Some((o.as_reference().ok(), dict(self.at(o))?))).collect()) }
    /// Not dizisini süzer. `keep`: ögenin kalıp kalmayacağı.
    pub fn keep_annots(&mut self, p: ObjectId, keep: impl Fn(&Agac, &Object) -> bool) {
        let Some(a) = self.list(self.page(p), "Annots") else { return };
        let left: Vec<Object> = a.iter().filter(|o| keep(self, o)).cloned().collect();
        if left.len() < a.len() { self.page_mut(p).set("Annots", Object::Array(left)) }
    }
    /// Notları tek tek değiştirir.
    pub fn each_annot(&mut self, p: ObjectId, mut f: impl FnMut(&mut Dictionary)) {
        let Some(a) = self.list(self.page(p), "Annots") else { return };
        let mut a = a.clone();
        for o in &mut a { match o { Object::Reference(id) => { if let Ok(d) = self.d.get_dictionary_mut(*id) { f(d) } } Object::Dictionary(d) => f(d), _ => {} } }
        if a.iter().any(|o| matches!(o, Object::Dictionary(_))) { self.page_mut(p).set("Annots", Object::Array(a)) }
    }
    /// Bütün sözlükler, her biri bir kez.
    pub fn each<'a>(&'a self, mut f: impl FnMut(&'a Dictionary)) { for o in self.d.objects.values() { visit(o, &mut f) } }
    pub fn each_mut(&mut self, mut f: impl FnMut(&mut Dictionary)) { for o in self.d.objects.values_mut() { visit_mut(o, &mut f) } }
    /// Sayfanın içerik akışları.
    pub fn contents(&self, p: ObjectId) -> Vec<Object> {
        let Ok(c) = self.page(p).get(b"Contents") else { return vec![] };
        match self.at(c) { Object::Array(a) => a.clone(), Object::Stream(_) => vec![c.clone()], _ => vec![] }
    }
    pub fn content(&self, p: ObjectId) -> Vec<u8> { let mut out = vec![]; for c in self.contents(p) { if let Some(s) = stream(self.at(&c)) { out.extend(decoded(s)); out.push(b'\n') } } out }
    pub fn add(&mut self, o: impl Into<Object>) -> Object { Object::Reference(self.d.add_object(o)) }
    /// Sayfadaki notun dikdörtgeni, ekranda göründüğü gibi.
    pub fn to_seen(&self, p: ObjectId, x: f64, y: f64) -> (f64, f64) {
        let b = self.crop(p);
        let (u, v) = (x - b.x, y - b.y);
        match self.turn(p) { 90 => (v, u), 180 => (b.w - u, v), 270 => (b.h - v, b.w - u), _ => (u, b.h - v) }
    }
    pub fn seen_rect(&self, p: ObjectId, a: (f64, f64), b: (f64, f64)) -> Rect { let (p, q) = (self.to_seen(p, a.0, a.1), self.to_seen(p, b.0, b.1)); Rect { x: p.0.min(q.0), y: p.1.min(q.1), w: (p.0 - q.0).abs(), h: (p.1 - q.1).abs() } }
}
/// Bir sözlüğe giden yol; başlangıç yoksa katalogdan başlar.
pub struct Yol { pub start: Option<ObjectId>, pub keys: Vec<&'static str> }
pub fn yol<const N: usize>(keys: [&'static str; N]) -> Yol { Yol { start: None, keys: keys.to_vec() } }
