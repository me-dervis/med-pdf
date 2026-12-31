//! Dosyayı baştan sona tarayan PDF okuyucusu. İmza işlerinde kullanılır: bir baytın hangi nesneye ait olduğu, tablolara güvenmeden bilinmelidir.
use crate::agac::{Agac, decoded, dict, list, name, num};
use lopdf::{Dictionary, Document, Object, Stream, StringFormat};
use memchr::memmem::find;
use std::collections::BTreeMap;

pub fn space(c: u8) -> bool { matches!(c, 0 | 9 | 10 | 12 | 13 | 32) }
fn regular(c: u8) -> bool { !space(c) && !b"()<>[]{}/%".contains(&c) }
pub struct Oku<'a> { pub b: &'a [u8], pub i: usize }
impl<'a> Oku<'a> {
    pub fn at(b: &'a [u8], i: usize) -> Oku<'a> { Oku { b, i: i.min(b.len()) } }
    fn rest(&self) -> &'a [u8] { &self.b[self.i..] }
    /// Boşlukları ve açıklamaları geçer. `%%EOF`tan hemen sonra, satır atlamadan yeni nesne başlayabilir (sonradan eklenmiş bölüm).
    pub fn skip(&mut self) { while let Some(&c) = self.b.get(self.i) { if space(c) { self.i += 1 } else if self.rest().starts_with(b"%%EOF") { self.i += 5 } else if c == b'%' { while self.b.get(self.i).is_some_and(|c| *c != 10 && *c != 13) { self.i += 1 } } else { break } } }
    pub fn word(&mut self, w: &str) -> bool { let ok = self.rest().starts_with(w.as_bytes()); if ok { self.i += w.len() } ok }
    pub fn digits(&mut self) -> Option<u64> {
        let n = self.rest().iter().take_while(|c| c.is_ascii_digit()).count();
        let v = std::str::from_utf8(&self.rest()[..n]).ok()?.parse().ok()?;
        self.i += n;
        Some(v)
    }
    /// `12 0 obj`; yoksa yerinde kalır.
    pub fn head(&mut self) -> Option<(u32, u16)> {
        let from = self.i;
        let r = (|| { self.skip(); let n = self.digits()?; self.skip(); let g = self.digits()?; self.skip(); if self.word("obj") { Some((n.try_into().ok()?, g.try_into().ok()?)) } else { None } })();
        if r.is_none() { self.i = from }
        r
    }
    pub fn object(&mut self) -> Option<Object> { self.value(0) }
    fn value(&mut self, depth: usize) -> Option<Object> {
        if depth > 100 { return None }
        self.skip();
        match *self.b.get(self.i)? {
            b'/' => { self.i += 1; Some(Object::Name(self.name())) }
            b'(' => self.literal(),
            b'<' if self.b.get(self.i + 1) == Some(&b'<') => {
                self.i += 2;
                let mut d = Dictionary::new();
                loop {
                    self.skip();
                    if self.word(">>") { break }
                    if !self.word("/") { return None }
                    let k = self.name();
                    d.set(k, self.value(depth + 1)?);
                }
                self.stream(d)
            }
            b'<' => {
                let n = self.rest().iter().position(|c| *c == b'>')?;
                let mut h: Vec<u8> = self.rest()[1..n].iter().filter(|c| !space(**c)).map(|c| (*c as char).to_digit(16).map(|v| v as u8)).collect::<Option<_>>()?;
                if h.len() % 2 == 1 { h.push(0) }
                self.i += n + 1;
                Some(Object::String(h.chunks(2).map(|c| c[0] << 4 | c[1]).collect(), StringFormat::Hexadecimal))
            }
            b'[' => { self.i += 1; let mut a = vec![]; loop { self.skip(); if self.word("]") { return Some(Object::Array(a)) } a.push(self.value(depth + 1)?) } }
            b'+' | b'-' | b'.' | b'0'..=b'9' => self.number(),
            _ => {
                let n = self.rest().iter().take_while(|c| regular(**c)).count();
                let w = &self.rest()[..n];
                self.i += n;
                match w { b"true" => Some(Object::Boolean(true)), b"false" => Some(Object::Boolean(false)), b"null" => Some(Object::Null), _ => { self.i -= n; None } }
            }
        }
    }
    fn name(&mut self) -> Vec<u8> {
        let mut out = vec![];
        while let Some(&c) = self.b.get(self.i).filter(|c| regular(**c)) {
            let hex = self.b.get(self.i + 1..self.i + 3).and_then(|h| Some((h[0] as char).to_digit(16)? << 4 | (h[1] as char).to_digit(16)?));
            if let (b'#', Some(h)) = (c, hex) { out.push(h as u8); self.i += 3 } else { out.push(c); self.i += 1 }
        }
        out
    }
    fn number(&mut self) -> Option<Object> {
        let n = self.rest().iter().take_while(|c| c.is_ascii_digit() || b"+-.".contains(c)).count();
        let t = std::str::from_utf8(&self.rest()[..n]).ok()?;
        self.i += n;
        if t.bytes().all(|c| c.is_ascii_digit()) {
            // `12 0 R`
            let keep = self.i;
            if let Ok(id) = t.parse::<u32>() && let Some(g) = { self.skip(); self.digits() } { self.skip(); if self.word("R") && !self.b.get(self.i).is_some_and(|c| regular(*c)) && let Ok(g) = u16::try_from(g) { return Some(Object::Reference((id, g))) } }
            self.i = keep;
        }
        if let Ok(v) = t.parse::<i64>() { return Some(Object::Integer(v)) }
        // "--5" ve "5-3" gibi bozuk sayılar baştaki sayı kadar okunur.
        let neg = t.starts_with('-');
        let t = t.trim_start_matches(['+', '-']);
        let v: f64 = t.split(['+', '-']).next()?.parse().ok()?;
        Some(Object::Real(if neg { -v } else { v }))
    }
    fn literal(&mut self) -> Option<Object> {
        let (mut out, mut depth) = (vec![], 0);
        loop {
            let c = *self.b.get(self.i)?;
            self.i += 1;
            match c {
                b'(' => { depth += 1; if depth > 1 { out.push(c) } }
                b')' => { depth -= 1; if depth == 0 { return Some(Object::String(out, StringFormat::Literal)) } out.push(c) }
                b'\\' => {
                    let e = *self.b.get(self.i)?;
                    self.i += 1;
                    match e {
                        b'n' => out.push(10), b'r' => out.push(13), b't' => out.push(9), b'b' => out.push(8), b'f' => out.push(12),
                        b'\r' => { if self.b.get(self.i) == Some(&10) { self.i += 1 } } b'\n' => {}
                        b'0'..=b'7' => { let mut v = (e - b'0') as u32; for _ in 0..2 { match self.b.get(self.i) { Some(d @ b'0'..=b'7') => { v = v * 8 + (d - b'0') as u32; self.i += 1 } _ => break } } out.push(v as u8) }
                        _ => out.push(e)
                    }
                }
                b'\r' => { if self.b.get(self.i) == Some(&10) { self.i += 1 } out.push(10) }
                _ => out.push(c)
            }
        }
    }
    fn stream(&mut self, d: Dictionary) -> Option<Object> {
        let keep = self.i;
        self.skip();
        if !self.word("stream") { self.i = keep; return Some(Object::Dictionary(d)) }
        if self.word("\r\n") || self.word("\n") || self.word("\r") {}
        let from = self.i;
        if let Some(n) = d.get(b"Length").ok().and_then(num).filter(|n| *n >= 0.0) {
            let mut e = Oku::at(self.b, from.saturating_add(n as usize));
            e.skip();
            if e.word("endstream") { self.i = e.i; return Some(Object::Stream(Stream { dict: d, content: self.b[from..from + n as usize].to_vec(), allows_compression: false, start_position: None })) }
        }
        let n = find(&self.b[from..], b"endstream")?;
        self.i = from + n + 9;
        let body = &self.b[from..from + n];
        let body = body.strip_suffix(b"\r\n").or_else(|| body.strip_suffix(b"\n")).or_else(|| body.strip_suffix(b"\r")).unwrap_or(body);
        Some(Object::Stream(Stream { dict: d, content: body.to_vec(), allows_compression: false, start_position: None }))
    }
}
pub fn kind(o: &Object) -> &[u8] { match o { Object::Stream(s) => s.dict.get(b"Type").and_then(Object::as_name).unwrap_or(b""), _ => b"" } }
/// Nesne akışının içindekiler: numara ve değer.
pub fn packed(s: &Stream) -> Option<Vec<(u32, Object)>> {
    let data = decoded(s);
    let first = s.dict.get(b"First").ok().and_then(num)? as usize;
    let head: Vec<usize> = std::str::from_utf8(data.get(..first)?).ok()?.split_ascii_whitespace().map(|x| x.parse().ok()).collect::<Option<_>>()?;
    head.chunks_exact(2).map(|c| Some((c[0] as u32, Oku::at(&data, first + c[1]).object()?))).collect()
}

/// Dosyadaki bütün nesneler; aynı numara yinelenirse sonuncusu geçerlidir.
pub struct Dosya { pub objects: BTreeMap<u32, (u16, Object)>, pub trailer: Dictionary }
impl Dosya {
    pub fn scan(b: &[u8]) -> Option<Dosya> {
        let mut f = Dosya { objects: BTreeMap::new(), trailer: Dictionary::new() };
        let mut o = Oku::at(b, find(&b[..b.len().min(2048)], b"%PDF")?);
        loop {
            o.skip();
            if o.i >= b.len() { break }
            if let Some((n, g)) = o.head() {
                match o.object() {
                    Some(v) => {
                        if let Object::Stream(s) = &v {
                            match kind(&v) { b"ObjStm" => for (n, v) in packed(s).unwrap_or_default() { f.objects.insert(n, (0, v)); }, b"XRef" => f.learn(&s.dict), _ => {} }
                        }
                        f.objects.insert(n, (g, v));
                        o.skip();
                        o.word("endobj");
                    }
                    // Okunamayan nesne atlanır.
                    None => match find(o.rest(), b"endobj") { Some(k) => o.i += k + 6, None => break }
                }
            } else if o.word("xref") {
                // `0 6`, ardından `0000000000 65535 f` satırları.
                loop { o.skip(); let keep = o.i; if o.digits().is_none() { break } o.skip(); if o.digits().is_none() { o.i = keep; break } o.skip(); if !o.word("n") { o.word("f"); } }
            } else if o.word("trailer") { if let Some(Object::Dictionary(d)) = o.object() { f.learn(&d) } }
            else if o.word("startxref") { o.skip(); o.digits(); }
            else { o.i += o.rest().iter().skip(1).position(|c| *c == 10 || *c == 13).map_or(o.rest().len(), |k| k + 1) }
        }
        f.trailer.get(b"Root").ok()?.as_reference().ok()?;
        Some(f)
    }
    fn learn(&mut self, d: &Dictionary) { for k in ["Root", "Info", "ID", "Encrypt"] { if let Ok(v) = d.get(k.as_bytes()) { self.trailer.set(k, v.clone()) } } }
    pub fn get(&self, n: u32) -> Option<&Object> { self.objects.get(&n).map(|o| &o.1) }
    /// Başvuruysa gösterdiği değer.
    pub fn at<'a>(&'a self, o: &'a Object) -> &'a Object { match o { Object::Reference((n, _)) => self.get(*n).unwrap_or(&Object::Null), _ => o } }
    pub fn root(&self) -> Option<&Dictionary> { dict(self.at(self.trailer.get(b"Root").ok()?)) }
    pub fn last(&self) -> u32 { self.objects.keys().last().copied().unwrap_or(0) }
    pub fn tree(self) -> Option<Agac> {
        self.root()?;
        let mut d = Document::new();
        d.max_id = self.last();
        // Başvurular nesnenin yazılı kuşak numarasını taşır.
        d.objects = self.objects.into_iter().map(|(n, (g, o))| ((n, g), o)).collect();
        d.trailer = self.trailer;
        Some(Agac { d })
    }
}
/// Nesneyi dosyaya yazıldığı gibi yazar.
pub fn write(o: &Object, out: &mut Vec<u8>) {
    let put = |out: &mut Vec<u8>, k: &[u8]| { out.push(b'/'); for &c in k { if regular(c) && c != b'#' && (33..127).contains(&c) { out.push(c) } else { out.extend(format!("#{c:02X}").bytes()) } } };
    match o {
        Object::Null => out.extend(b"null"), Object::Boolean(b) => out.extend(b.to_string().bytes()), Object::Integer(i) => out.extend(i.to_string().bytes()), Object::Real(r) => out.extend(r.to_string().bytes()),
        Object::Name(n) => put(out, n), Object::Reference((n, g)) => out.extend(format!("{n} {g} R").bytes()),
        Object::String(s, StringFormat::Hexadecimal) => { out.push(b'<'); for c in s { out.extend(format!("{c:02x}").bytes()) } out.push(b'>') }
        Object::String(s, _) => { out.push(b'('); for &c in s { match c { b'(' | b')' | b'\\' => out.extend([b'\\', c]), 13 => out.extend(b"\\r"), _ => out.push(c) } } out.push(b')') }
        Object::Array(a) => { out.push(b'['); for (i, x) in a.iter().enumerate() { if i > 0 { out.push(b' ') } write(x, out) } out.push(b']') }
        Object::Dictionary(d) => { out.extend(b"<<"); for (k, v) in d.iter() { put(out, k); out.push(b' '); write(v, out) } out.extend(b">>") }
        Object::Stream(s) => { write(&Object::Dictionary(s.dict.clone()), out); out.extend(b"stream\n"); out.extend(&s.content); out.extend(b"\nendstream") }
    }
}
pub fn text_of(o: &Object) -> String { name(o) }
pub fn items(o: &Object) -> &[Object] { list(o).map_or(&[], |a| a) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn values() {
        let t = b"<</A#20b [1 -2.5 .5 12 0 R (a\\(b\\051(c)\\101\\\n) <4 1 5>]/N null/T true>>";
        let o = Oku::at(t, 0).object().unwrap();
        let mut w = vec![];
        write(&o, &mut w);
        assert_eq!(String::from_utf8(w.clone()).unwrap(), "<</A#20b [1 -2.5 0.5 12 0 R (a\\(b\\)\\(c\\)A) <4150>]/N null/T true>>");
        assert_eq!(Oku::at(&w, 0).object().unwrap(), o);
        assert!(Oku::at(b"[1 2", 0).object().is_none() && Oku::at(b"<</A", 0).object().is_none());
        assert!(Oku::at(&[b'['; 5000], 0).object().is_none());
    }
    #[test]
    fn last_one_wins() {
        let f = Dosya::scan(b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj 2 0 obj<</Length 9 0 R>>stream\nx 7 0 obj\nendstream endobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer<</Root 1 0 R>>startxref 5 %%EOF\n2 0 obj 5 endobj trailer<</Root 1 0 R/Prev 5>>").unwrap();
        assert_eq!(Dosya::scan(b"%PDF-1.4\n2 0 obj 4 endobj trailer<</Root 1 0 R>>startxref 5\n%%EOF2 0 obj 5 endobj\ntrailer<</Root 1 0 R/Prev 5>>").unwrap().get(2), Some(&Object::Integer(5)));
        assert_eq!((f.last(), f.get(2)), (2, Some(&Object::Integer(5))));
        assert!(f.root().is_some());
    }
}
