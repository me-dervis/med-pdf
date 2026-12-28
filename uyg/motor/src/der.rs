//! İmza yapıları için DER okuyucu ve yazıcı. Büyük iptal listeleri ağaca açılmadan, öge öge taranır.
use chrono::{TimeZone, Utc};
use std::borrow::Cow;

fn len(n: usize) -> Vec<u8> {
    if n < 128 { return vec![n as u8] }
    let b: Vec<u8> = n.to_be_bytes().into_iter().skip_while(|x| *x == 0).collect();
    [vec![0x80 | b.len() as u8], b].concat()
}
pub fn tlv(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
    let body = parts.concat();
    [vec![tag], len(body.len()), body].concat()
}
pub fn seq(p: &[&[u8]]) -> Vec<u8> { tlv(0x30, p) }
/// DER, SET OF öğelerinin sıralı olmasını ister.
pub fn set_of(p: &[&[u8]]) -> Vec<u8> { let mut p = p.to_vec(); p.sort(); tlv(0x31, &p) }
pub fn octets(b: &[u8]) -> Vec<u8> { tlv(4, &[b]) }
pub const NUL: &[u8] = &[5, 0];
/// Baştaki sıfırları atılmış sayı.
pub fn slim(b: &[u8]) -> &[u8] { let i = b.iter().take_while(|x| **x == 0).count(); &b[i.min(b.len().saturating_sub(1))..] }
pub fn uint(b: &[u8]) -> Vec<u8> { let v = slim(b); if v.first().is_some_and(|x| x & 0x80 != 0) { tlv(2, &[&[0], v]) } else { tlv(2, &[v]) } }
pub fn int(n: u8) -> Vec<u8> { uint(&[n]) }
pub fn oid(s: &str) -> Vec<u8> {
    let v: Vec<u64> = s.split('.').map(|x| x.parse().unwrap()).collect();
    let mut out = vec![(v[0] * 40 + v[1]) as u8];
    for &n in &v[2..] {
        let mut g = vec![(n % 128) as u8];
        let mut v = n / 128;
        while v > 0 { g.insert(0, (v % 128) as u8 | 0x80); v /= 128 }
        out.extend(g);
    }
    tlv(6, &[&out])
}

#[derive(Clone, Copy, Debug)]
pub struct Oge<'a> { pub tag: u8, pub body: &'a [u8], pub raw: &'a [u8] }
/// Verinin başındaki tek öge; sonraki dolgu baytları ayrılır.
pub fn first(b: &[u8]) -> Option<Oge<'_>> {
    let l = *b.get(1)?;
    let (head, n) = if l < 128 { (2, l as usize) } else {
        let k = (l & 0x7f) as usize;
        if !(1..=4).contains(&k) { return None }
        (2 + k, b.get(2..2 + k)?.iter().fold(0usize, |v, x| v << 8 | *x as usize))
    };
    let raw = b.get(..head.checked_add(n)?)?;
    Some(Oge { tag: b[0], body: &raw[head..], raw })
}
/// Yan yana duran ögeler; bozuk yerde durur ve `None` verir.
pub struct Kids<'a>(&'a [u8]);
pub fn kids(b: &[u8]) -> Kids<'_> { Kids(b) }
impl<'a> Iterator for Kids<'a> {
    type Item = Option<Oge<'a>>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.0.is_empty() { return None }
        let o = first(self.0);
        self.0 = o.map_or(&[], |o| &self.0[o.raw.len()..]);
        Some(o)
    }
}
impl<'a> Oge<'a> {
    pub fn kids(&self) -> Option<Vec<Oge<'a>>> { kids(self.body).collect() }
    /// Beklenen türdeyse kendisi.
    pub fn is(self, tag: u8) -> Option<Oge<'a>> { (self.tag == tag).then_some(self) }
    /// İçindeki tek öge.
    pub fn inner(&self) -> Option<Oge<'a>> { first(self.body) }
    pub fn oid(&self) -> Option<String> { self.is(6).and_then(|o| decode_oid(o.body)) }
    /// `[0]` BIT STRING içeriği; kullanılmayan bit sayısı atılır.
    pub fn bits(&self) -> Option<&'a [u8]> { self.is(3)?.body.get(1..) }
}
pub fn decode_oid(b: &[u8]) -> Option<String> {
    let (mut out, mut v) = (vec![], 0u64);
    for x in b { v = v.checked_mul(128)? + (x & 0x7f) as u64; if x & 0x80 == 0 { out.push(v); v = 0 } }
    let a = (out.first()? / 40).min(2);
    let rest = out[1..].iter().map(|n| format!(".{n}")).collect::<String>();
    Some(format!("{a}.{}{rest}", out[0] - a * 40))
}
/// UTCTime ve GeneralizedTime; 1970'ten beri geçen milisaniye.
pub fn time(o: &Oge) -> Option<i64> {
    let s = std::str::from_utf8(o.body).ok()?.strip_suffix('Z')?;
    let (s, part) = s.split_once('.').map_or((s, "0"), |(a, b)| (a, b));
    let wide = match o.tag { 0x17 => 2, 0x18 => 4, _ => return None };
    if s.len() != wide + 10 || !s.bytes().chain(part.bytes()).all(|c| c.is_ascii_digit()) { return None }
    let n = |a: usize| s[a..a + 2].parse::<u32>().unwrap();
    let y: i32 = s[..wide].parse().ok()?;
    let y = if wide == 4 { y } else if y < 50 { y + 2000 } else { y + 1900 };
    let ms: i64 = format!("{part:0<3}")[..3].parse().ok()?;
    Some(Utc.with_ymd_and_hms(y, n(wide), n(wide + 2), n(wide + 4), n(wide + 6), n(wide + 8)).single()?.timestamp_millis() + ms)
}

/// BER yazılmış veriyi (belirsiz uzunluk, parçalı yazı) DER uzunluklarına çevirir; zaten düzgünse kopyalamaz.
pub fn normal(b: &[u8]) -> Option<Cow<'_, [u8]>> {
    fn indefinite(b: &[u8], depth: usize) -> bool {
        if depth > 40 { return true }
        kids(b).any(|o| match o { None => true, Some(o) => o.tag == 0x24 || (o.tag & 0x20 != 0 && indefinite(o.body, depth + 1)) })
    }
    let one = first(b);
    if let Some(o) = one && !indefinite(o.raw, 0) { return Some(Cow::Borrowed(o.raw)) }
    Some(Cow::Owned(rewrite(b, 0)?.0))
}
/// Yeniden yazılan öge ve kaynakta tuttuğu yer.
fn rewrite(b: &[u8], depth: usize) -> Option<(Vec<u8>, usize)> {
    if depth > 40 { return None }
    let (tag, l) = (*b.first()?, *b.get(1)?);
    let mut body = vec![];
    let mut join = |part: &[u8]| -> Option<()> { if tag == 0x24 { body.extend(first(part)?.body) } else { body.extend(part) } Some(()) };
    let used;
    if l == 0x80 {
        if tag & 0x20 == 0 { return None }
        let mut at = 2;
        while b.get(at..at + 2)? != [0, 0] { let (x, n) = rewrite(&b[at..], depth + 1)?; join(&x)?; at += n }
        used = at + 2;
    } else {
        let o = first(b)?;
        used = o.raw.len();
        if tag & 0x20 == 0 { return Some((o.raw.to_vec(), used)) }
        let mut at = 0;
        while at < o.body.len() { let (x, n) = rewrite(&o.body[at..], depth + 1)?; join(&x)?; at += n }
    }
    Some((tlv(if tag == 0x24 { 4 } else { tag }, &[&body]), used))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oids_and_times() {
        for s in ["1.2.840.113549.1.7.2", "2.16.840.1.101.3.4.2.1", "2.5.29.15"] { assert_eq!(first(&oid(s)).unwrap().oid().unwrap(), s) }
        assert_eq!(time(&first(b"\x18\x0f20261224183000Z").unwrap()), Some(1_798_137_000_000));
        assert_eq!(time(&first(b"\x18\x1220261224183000.25Z").unwrap()), Some(1_798_137_000_250));
        assert_eq!(time(&first(b"\x17\x0d261224183000Z").unwrap()), Some(1_798_137_000_000));
    }
    #[test]
    fn ber_becomes_der() {
        assert_eq!(normal(b"\x30\x80\x24\x80\x04\x02ab\x04\x01c\0\0\x02\x01\x05\0\0xx").unwrap().as_ref(), b"\x30\x08\x04\x03abc\x02\x01\x05");
        assert_eq!(normal(b"\x30\x03\x02\x01\x05\0\0").unwrap().as_ref(), b"\x30\x03\x02\x01\x05");
        assert!(normal(b"\x30\x80\x02\x01").is_none() && first(b"\x30\x84\xff\xff\xff\xff").is_none() && first(b"\x30\x05a").is_none());
    }
}
