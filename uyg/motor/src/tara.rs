//! Sayfa içeriğini komut komut okur: hangi yazı tipi, renk ve saydamlık gerçekten kullanılıyor.
use crate::agac::{self, Agac, decoded, dict, list, name, stream};
use lopdf::{Dictionary, Object, ObjectId, Stream};
use std::collections::HashSet;

#[derive(Default)]
pub struct Usage<'a> { pub fonts: Vec<&'a Dictionary>, pub colors: Vec<String>, pub spots: Vec<String>, pub transparent: bool, pub images: Vec<&'a Dictionary>, pub ps: bool }
impl Usage<'_> { pub fn has(&self, c: &str) -> bool { self.colors.iter().any(|x| x == c) } }
pub enum Token { Op(String), Name(String), Other }
fn space(c: u8) -> bool { matches!(c, 0 | 9 | 10 | 12 | 13 | 32) }
fn delim(c: u8) -> bool { matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%') }
pub fn tokens(b: &[u8], mut f: impl FnMut(Token)) {
    let mut i = 0;
    let word = |i: &mut usize| { let s = *i; while *i < b.len() && !space(b[*i]) && !delim(b[*i]) { *i += 1 } b[s..*i].iter().map(|c| *c as char).collect::<String>() };
    while i < b.len() {
        let c = b[i];
        if space(c) { i += 1; continue }
        if c == b'%' { while i < b.len() && b[i] != 10 && b[i] != 13 { i += 1 } continue }
        if c == b'(' { let mut deep = 0; loop { match b[i] { b'\\' => i += 1, b'(' => deep += 1, b')' => deep -= 1, _ => {} } i += 1; if deep == 0 || i >= b.len() { break } } f(Token::Other); continue }
        if c == b'<' && b.get(i + 1) != Some(&b'<') { while i < b.len() && b[i] != b'>' { i += 1 } i += 1; f(Token::Other); continue }
        if c == b'/' {
            i += 1;
            let w: Vec<u8> = word(&mut i).chars().map(|c| c as u8).collect();
            let (mut out, mut k) = (vec![], 0);
            while k < w.len() { match (w[k], w.get(k + 1..k + 3).and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok())) { (b'#', Some(v)) => { out.push(v); k += 3 } (v, _) => { out.push(v); k += 1 } } }
            f(Token::Name(String::from_utf8_lossy(&out).into_owned()));
            continue
        }
        if delim(c) { i += 1; f(Token::Other); continue }
        let w = word(&mut i);
        if w.starts_with(['-', '+', '.']) || w.as_bytes()[0].is_ascii_digit() { if w.parse::<f64>().is_ok() { f(Token::Other); continue } }
        let inline = w == "ID";
        f(Token::Op(w));
        if inline {
            // Satır içi resmin baytları komut değildir; boşlukla çevrili EI'ye kadar atlanır.
            i += 1;
            while i < b.len() && !(space(b[i]) && b.get(i + 1) == Some(&b'E') && b.get(i + 2) == Some(&b'I') && b.get(i + 3).is_none_or(|c| space(*c))) { i += 1 }
        }
    }
}
fn once(l: &mut Vec<String>, s: &str) { if !l.iter().any(|x| x == s) { l.push(s.into()) } }
struct Gez<'a> { a: &'a Agac, u: Usage<'a>, seen: HashSet<*const Dictionary> }
type Res<'a> = Option<&'a Dictionary>;
impl<'a> Gez<'a> {
    fn sub(&self, d: Res<'a>, k: &str, name: &str) -> &'a Object { match d.and_then(|d| self.a.dict(d, k)) { Some(d) => self.a.get(d, name), None => &Object::Null } }
    fn font(&mut self, f: &'a Dictionary) { if !self.u.fonts.iter().any(|x| std::ptr::eq(*x, f)) { self.u.fonts.push(f) } }
    /// Renk uzayının baskıdaki karşılığı; özel renkler adıyla ayrıca toplanır.
    fn color(&mut self, o: &'a Object, res: Res<'a>, deep: usize) {
        if deep > 6 { return }
        if let Object::Name(_) = o { self.named(&name(o), res, deep) }
        let Some(l) = list(o).filter(|l| !l.is_empty()) else { return };
        let a = self.a;
        let at = |i: usize| l.get(i).map_or(&Object::Null, |o| a.at(o));
        let kind = name(at(0));
        match kind.as_str() {
            "ICCBased" => { let n = stream(at(1)).and_then(|s| a.num(&s.dict, "N")); once(&mut self.u.colors, if n == Some(4.0) { "icc-cmyk" } else { "icc" }) }
            "Separation" => { let n = name(at(1)); if n != "None" && n != "All" { once(&mut self.u.spots, &n) } self.color(at(2), res, deep + 1) }
            "DeviceN" => { for x in list(at(1)).into_iter().flatten() { let n = name(a.at(x)); if !["", "None", "Cyan", "Magenta", "Yellow", "Black"].contains(&n.as_str()) { once(&mut self.u.spots, &n) } } self.color(at(2), res, deep + 1) }
            "Indexed" | "I" | "Pattern" => self.color(at(1), res, deep + 1),
            "Lab" | "CalRGB" | "CalGray" => once(&mut self.u.colors, "icc"),
            _ => self.color(at(0), res, deep + 1)
        }
    }
    fn named(&mut self, n: &str, res: Res<'a>, deep: usize) {
        let known = match n { "DeviceRGB" | "RGB" => "rgb", "DeviceCMYK" | "CMYK" => "cmyk", "DeviceGray" | "G" => "gray", "CalRGB" | "CalGray" => "icc", "Pattern" => return, _ => { let next = self.sub(res, "ColorSpace", n); if name(next) != n { self.color(next, res, deep + 1) } return } };
        once(&mut self.u.colors, known)
    }
    fn run(&mut self, b: &[u8], res: Res<'a>) {
        let mut last: Vec<String> = vec![];
        let mut ops: Vec<(String, Vec<String>)> = vec![];
        tokens(b, |t| match t { Token::Name(n) => last.push(n), Token::Op(o) => { let l = std::mem::take(&mut last); if matches!(o.as_str(), "Tf" | "rg" | "RG" | "k" | "K" | "g" | "G" | "cs" | "CS" | "scn" | "SCN" | "sh" | "gs" | "Do" | "ID") { ops.push((o, l)) } } Token::Other => {} });
        for (op, l) in ops {
            let name = l.last().map_or("", |s| s);
            match op.as_str() {
                "Tf" => if let Some(f) = dict(self.sub(res, "Font", name)) { self.font(f); self.type3(f, res) },
                "rg" | "RG" => once(&mut self.u.colors, "rgb"), "k" | "K" => once(&mut self.u.colors, "cmyk"), "g" | "G" => once(&mut self.u.colors, "gray"),
                "cs" | "CS" => self.named(name, res, 0),
                "scn" | "SCN" => if !name.is_empty() { match self.sub(res, "Pattern", name) { Object::Stream(s) => self.form(s, res), Object::Dictionary(d) => { let s = self.a.get(d, "Shading"); self.shade(s, res) } _ => {} } },
                "sh" => { let s = self.sub(res, "Shading", name); self.shade(s, res) }
                "gs" => if let Some(g) = dict(self.sub(res, "ExtGState", name)) { self.state(g, res) },
                "Do" => if let Some(x) = stream(self.sub(res, "XObject", name)) { self.object(x, res) },
                // Satır içi resim: renk uzayı CS anahtarından sonra gelir.
                _ => if let Some(n) = l.iter().position(|n| n == "CS" || n == "ColorSpace").and_then(|i| l.get(i + 1)) { self.named(n, res, 0) }
            }
        }
    }
    fn shade(&mut self, s: &'a Object, res: Res<'a>) { let d = match s { Object::Stream(s) => &s.dict, Object::Dictionary(d) => d, _ => return }; let c = self.a.get(d, "ColorSpace"); self.color(c, res, 0) }
    fn state(&mut self, g: &'a Dictionary, res: Res<'a>) {
        let a = self.a;
        let blend = match a.get(g, "BM") { Object::Array(l) => l.first().map_or(&Object::Null, |o| a.at(o)), o => o };
        let mask = a.dict(g, "SMask");
        if a.num(g, "ca").unwrap_or(1.0) < 1.0 || a.num(g, "CA").unwrap_or(1.0) < 1.0 || mask.is_some() || (!blend.is_null() && !["Normal", "Compatible"].contains(&name(blend).as_str())) { self.u.transparent = true }
        if let Some(f) = mask.and_then(|m| stream(a.get(m, "G"))) { self.form(f, res) }
        if let Some(f) = a.list(g, "Font").and_then(|l| dict(a.at(l.first()?))) { self.font(f) }
    }
    fn form(&mut self, s: &'a Stream, res: Res<'a>) { if self.seen.insert(&s.dict) { let own = self.a.dict(&s.dict, "Resources").or(res); self.run(&decoded(s), own) } }
    fn object(&mut self, s: &'a Stream, res: Res<'a>) {
        let a = self.a;
        match a.name(&s.dict, "Subtype").as_str() {
            "PS" => self.u.ps = true,
            "Form" => { if let Some(g) = a.dict(&s.dict, "Group") && a.name(g, "S") == "Transparency" { self.color(a.get(g, "CS"), res, 0) } self.form(s, res) }
            "Image" => {
                if !self.seen.insert(&s.dict) { return }
                self.u.images.push(&s.dict);
                if stream(a.get(&s.dict, "SMask")).is_some() { self.u.transparent = true }
                if !agac::is_true(a.get(&s.dict, "ImageMask")) { self.color(a.get(&s.dict, "ColorSpace"), res, 0) }
            }
            _ => {}
        }
    }
    fn type3(&mut self, f: &'a Dictionary, res: Res<'a>) {
        let a = self.a;
        if a.name(f, "Subtype") != "Type3" || !self.seen.insert(f) { return }
        let own = a.dict(f, "Resources").or(res);
        for (_, r) in a.dict(f, "CharProcs").into_iter().flat_map(|p| p.iter()) { if let Some(s) = stream(a.at(r)) { self.run(&decoded(s), own) } }
    }
}
pub fn scan_page(a: &Agac, page: ObjectId) -> Usage<'_> {
    let mut g = Gez { a, u: Usage::default(), seen: HashSet::new() };
    let res = dict(a.inherited(page, "Resources"));
    g.run(&a.content(page), res);
    for (_, n) in a.annots(page) {
        match a.dict(n, "AP").map(|p| a.get(p, "N")) { Some(Object::Stream(s)) => g.form(s, res), Some(Object::Dictionary(d)) => for (_, r) in d.iter() { if let Some(s) = stream(a.at(r)) { g.form(s, res) } }, _ => {} }
    }
    g.u
}
/// Yazı tipinin adı ve dosyada bulunup bulunmadığı.
pub fn font_info(a: &Agac, f: &Dictionary) -> (String, bool) {
    let raw = a.name(f, "BaseFont");
    let name = match raw.split_once('+') { Some((p, n)) if p.len() == 6 && p.bytes().all(|c| c.is_ascii_uppercase()) => n, _ => &raw };
    let name = if name.is_empty() { "adsız" } else { name }.to_string();
    if a.name(f, "Subtype") == "Type3" { return (name, true) }
    let real = match a.list(f, "DescendantFonts") { Some(l) => l.first().and_then(|o| dict(a.at(o))), None => Some(f) };
    let inside = real.and_then(|r| a.dict(r, "FontDescriptor")).is_some_and(|d| ["FontFile", "FontFile2", "FontFile3"].iter().any(|k| stream(a.get(d, k)).is_some()));
    (name, inside)
}
