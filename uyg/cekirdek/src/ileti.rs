//! Pencere, çekirdek ve motor süreçleri arasında dolaşan değerler. Baytlar JSON'a yazılmaz; `{"$b": sıra}` ile ekleri gösterir ve kopyalanmadan elden ele geçer.
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::io::{self, Read, Write};
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct Hata { pub code: &'static str, pub message: String }
pub type Sonuc<T> = Result<T, Hata>;
pub fn hata<T>(m: impl Into<String>) -> Sonuc<T> { Err(m.into().into()) }
impl From<String> for Hata { fn from(message: String) -> Hata { Hata { code: "", message } } }
impl From<&str> for Hata { fn from(m: &str) -> Hata { m.to_string().into() } }
impl From<io::Error> for Hata {
    fn from(e: io::Error) -> Hata {
        use io::ErrorKind::*;
        // 32 ve 33: dosya Windows'ta başka bir programda açık.
        if cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33)) { return "Dosya başka bir programda açık. Kapatıp yeniden dene.".into() }
        match e.kind() {
            NotFound => "Dosya bulunamadı. Taşınmış ya da silinmiş olabilir.",
            PermissionDenied => "Bu konuma erişim izni yok ya da dosya başka bir programda açık.",
            ResourceBusy => "Dosya başka bir programda açık. Kapatıp yeniden dene.",
            StorageFull => "Diskte yer kalmadı.",
            _ => "Dosya işlemi tamamlanamadı."
        }.into()
    }
}

pub type Bayt = Arc<Vec<u8>>;
#[derive(Clone, Default, Debug)]
pub struct Deger { pub v: Value, pub parts: Arc<Vec<Bayt>> }
impl From<Value> for Deger { fn from(v: Value) -> Deger { Deger { v, parts: Arc::default() } } }
impl From<Bayt> for Deger { fn from(b: Bayt) -> Deger { Deger { v: json!({ "$b": 0 }), parts: Arc::new(vec![b]) } } }
impl From<Vec<u8>> for Deger { fn from(b: Vec<u8>) -> Deger { Arc::new(b).into() } }
impl From<&str> for Deger { fn from(s: &str) -> Deger { json!(s).into() } }
impl From<String> for Deger { fn from(s: String) -> Deger { json!(s).into() } }
impl From<bool> for Deger { fn from(b: bool) -> Deger { json!(b).into() } }
impl From<f64> for Deger { fn from(n: f64) -> Deger { sayi(n).into() } }
impl From<usize> for Deger { fn from(n: usize) -> Deger { json!(n).into() } }
impl From<Vec<Deger>> for Deger { fn from(l: Vec<Deger>) -> Deger { dizi(l) } }
/// Tam sayılar JSON'da kesirsiz yazılır; motor sayfa numaralarını böyle bekler.
pub fn sayi(n: f64) -> Value { if n.fract() == 0.0 && n.abs() < 9e15 { json!(n as i64) } else { json!(n) } }

fn shift(v: &mut Value, by: usize) {
    match v {
        Value::Object(m) if m.len() == 1 && m.get("$b").is_some_and(Value::is_u64) => { let i = m["$b"].as_u64().unwrap(); m["$b"] = json!(i + by as u64) }
        Value::Object(m) => m.values_mut().for_each(|v| shift(v, by)),
        Value::Array(a) => a.iter_mut().for_each(|v| shift(v, by)),
        _ => {}
    }
}
fn join(parts: &mut Vec<Bayt>, d: Deger) -> Value {
    let mut v = d.v;
    if !d.parts.is_empty() { if !parts.is_empty() { shift(&mut v, parts.len()) } parts.extend(d.parts.iter().cloned()) }
    v
}
pub fn dizi(l: Vec<Deger>) -> Deger { let mut parts = vec![]; let v = Value::Array(l.into_iter().map(|d| join(&mut parts, d)).collect()); Deger { v, parts: Arc::new(parts) } }
pub fn nesne<const N: usize>(l: [(&str, Deger); N]) -> Deger { let mut parts = vec![]; let v = Value::Object(l.into_iter().map(|(k, d)| (k.to_string(), join(&mut parts, d))).collect()); Deger { v, parts: Arc::new(parts) } }
/// `nesne!{ "ad": değer, … }`
#[macro_export]
macro_rules! nesne { ($($k:literal : $v:expr),* $(,)?) => { $crate::ileti::nesne([$(($k, $crate::ileti::Deger::from($v))),*]) } }
#[macro_export]
macro_rules! dizi { ($($v:expr),* $(,)?) => { $crate::ileti::dizi(vec![$($crate::ileti::Deger::from($v)),*]) } }

impl Deger {
    pub fn get(&self, k: &str) -> Deger { Deger { v: self.v.get(k).cloned().unwrap_or(Value::Null), parts: self.parts.clone() } }
    pub fn at(&self, i: usize) -> Deger { Deger { v: self.v.get(i).cloned().unwrap_or(Value::Null), parts: self.parts.clone() } }
    /// Listenin ögeleri.
    pub fn list(&self) -> Vec<Deger> { self.v.as_array().into_iter().flatten().map(|v| Deger { v: v.clone(), parts: self.parts.clone() }).collect() }
    pub fn is_null(&self) -> bool { self.v.is_null() }
    pub fn bytes(&self) -> Sonuc<Bayt> { self.v.get("$b").and_then(Value::as_u64).and_then(|i| self.parts.get(i as usize)).cloned().ok_or_else(|| "Geçersiz işlem.".into()) }
    pub fn to<T: DeserializeOwned>(&self) -> Sonuc<T> { T::deserialize(&self.v).map_err(|_| "Geçersiz işlem.".into()) }
    pub fn str(&self) -> &str { self.v.as_str().unwrap_or("") }
    /// Nesneye alan ekler ya da değiştirir.
    pub fn with(self, k: &str, d: impl Into<Deger>) -> Deger {
        let mut parts = (*self.parts).clone();
        let v = join(&mut parts, d.into());
        let mut m = match self.v { Value::Object(m) => m, _ => Map::new() };
        m.insert(k.into(), v);
        Deger { v: Value::Object(m), parts: Arc::new(parts) }
    }
}
pub fn yaz<T: Serialize>(v: &T) -> Deger { serde_json::to_value(v).unwrap_or(Value::Null).into() }

/// [JSON boyu u32][ek sayısı u32][ek boyları u64…][JSON][ekler]
pub fn write(w: &mut impl Write, d: &Deger) -> io::Result<()> {
    let head = d.v.to_string();
    let mut h = Vec::with_capacity(8 + d.parts.len() * 8 + head.len());
    h.extend((head.len() as u32).to_le_bytes());
    h.extend((d.parts.len() as u32).to_le_bytes());
    for p in d.parts.iter() { h.extend((p.len() as u64).to_le_bytes()) }
    h.extend(head.as_bytes());
    w.write_all(&h)?;
    for p in d.parts.iter() { w.write_all(p)? }
    w.flush()
}
pub fn encode(d: &Deger) -> Vec<u8> { let mut out = Vec::with_capacity(64 + d.parts.iter().map(|p| p.len()).sum::<usize>()); let _ = write(&mut out, d); out }
pub fn read(r: &mut impl Read) -> io::Result<Deger> {
    let mut four = || -> io::Result<u32> { let mut b = [0; 4]; r.read_exact(&mut b)?; Ok(u32::from_le_bytes(b)) };
    let (n, k) = (four()?, four()?);
    if k > 1 << 20 { return Err(io::ErrorKind::InvalidData.into()) }
    let mut sizes = vec![];
    for _ in 0..k { let mut b = [0; 8]; r.read_exact(&mut b)?; sizes.push(u64::from_le_bytes(b)) }
    let mut block = |n: u64| -> io::Result<Vec<u8>> { let mut v = Vec::with_capacity(n.min(1 << 31) as usize); if r.take(n).read_to_end(&mut v)? as u64 == n { Ok(v) } else { Err(io::ErrorKind::UnexpectedEof.into()) } };
    let head = block(n as u64)?;
    let parts = sizes.into_iter().map(|s| block(s).map(Arc::new)).collect::<io::Result<_>>()?;
    Ok(Deger { v: serde_json::from_slice(&head)?, parts: Arc::new(parts) })
}

pub fn from_base64(s: &str) -> Option<Vec<u8>> { use base64::Engine; base64::engine::general_purpose::STANDARD.decode(s).ok() }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parts_follow_their_values() {
        let (a, b) = (Arc::new(vec![1u8]), Arc::new(vec![2u8, 3]));
        let one = nesne!{ "x": a.clone(), "y": 3usize };
        let all = dizi![one, "k", nesne!{ "list": dizi![b.clone(), a.clone()] }];
        let back = read(&mut &encode(&all)[..]).unwrap();
        assert_eq!((back.at(0).get("x").bytes().unwrap(), back.at(2).get("list").at(0).bytes().unwrap(), back.at(2).get("list").at(1).bytes().unwrap()), (a.clone(), b.clone(), a.clone()));
        assert_eq!(back.at(2).with("z", b.clone()).get("z").bytes().unwrap(), b);
        assert!(read(&mut &encode(&all)[..9]).is_err());
    }
}
