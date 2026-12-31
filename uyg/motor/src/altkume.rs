//! Bir yazı tipinden yalnızca kullanılan harfleri taşıyan küçük bir yazı tipi çıkarır (TrueType). Sınır dışı okuma boş döner; bozuk yazı tipi programı düşürmez.
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Clone, Copy)]
pub struct Font<'a>(pub &'a [u8]);
pub type Tables = HashMap<[u8; 4], (usize, usize)>;
impl<'a> Font<'a> {
    pub fn u8(&self, p: usize) -> Option<u8> { self.0.get(p).copied() }
    pub fn u16(&self, p: usize) -> Option<usize> { Some(u16::from_be_bytes(self.0.get(p..p + 2)?.try_into().ok()?) as usize) }
    pub fn i16(&self, p: usize) -> Option<i32> { Some(i16::from_be_bytes(self.0.get(p..p + 2)?.try_into().ok()?) as i32) }
    pub fn u32(&self, p: usize) -> Option<usize> { Some(u32::from_be_bytes(self.0.get(p..p + 4)?.try_into().ok()?) as usize) }
    /// Tabloların yeri ve boyu. Mac'in yazdığı tiplerin başında sürüm yerine "true" yazar.
    pub fn tables(&self) -> Option<Tables> {
        let v = self.u32(0)?;
        if v != 0x10000 && v != 0x74727565 { return None }
        let t: Tables = (0..self.u16(4)?).map(|i| { let p = 12 + i * 16; let (at, n) = (self.u32(p + 8)?, self.u32(p + 12)?); self.0.get(at..at.checked_add(n)?)?; Some((self.0.get(p..p + 4)?.try_into().ok()?, (at, n))) }).collect::<Option<_>>()?;
        [b"glyf", b"loca", b"head", b"hhea", b"hmtx", b"maxp", b"cmap"].iter().all(|k| t.contains_key(*k)).then_some(t)
    }
    /// Yazı tipinin sahibi belgeye gömülmesini yasaklamış mı?
    pub fn embeddable(&self) -> bool { self.tables().and_then(|t| t.get(b"OS/2").copied()).is_none_or(|o| self.u16(o.0 + 8).is_none_or(|v| v & 15 != 2)) }
}
/// Harfin yazı tipindeki şekil numarasını bulur.
#[derive(Clone, Copy)]
pub struct Harita { at: usize, wide: bool }
impl Harita {
    pub fn new(b: Font) -> Option<Harita> {
        let t = b.tables()?[b"cmap"].0;
        let (mut best, mut rank) = (None, 0);
        for i in 0..b.u16(t + 2)? {
            let p = t + 4 + i * 8;
            let (plat, enc, at) = (b.u16(p)?, b.u16(p + 2)?, t + b.u32(p + 4)?);
            let f = b.u16(at)?;
            let r = if f == 12 && (plat == 3 || plat == 0) { 3 } else if f == 4 && plat == 3 && enc == 1 { 2 } else if f == 4 && plat == 0 { 1 } else { 0 };
            if r > rank { rank = r; best = Some(Harita { at, wide: f == 12 }) }
        }
        best
    }
    /// Yoksa 0.
    pub fn find(&self, b: Font, c: u32) -> usize { self.look(b, c as usize).unwrap_or(0) }
    fn look(&self, b: Font, c: usize) -> Option<usize> {
        let at = self.at;
        if self.wide {
            let (mut lo, mut hi) = (0, b.u32(at + 12)?);
            while lo < hi { let m = (lo + hi) / 2; let p = at + 16 + m * 12; if c < b.u32(p)? { hi = m } else if c > b.u32(p + 4)? { lo = m + 1 } else { return Some(b.u32(p + 8)? + c - b.u32(p)?) } }
            return None
        }
        if c > 0xffff { return None }
        let seg = b.u16(at + 6)? / 2;
        for i in 0..seg {
            if c > b.u16(at + 14 + i * 2)? { continue }
            let from = b.u16(at + 16 + seg * 2 + i * 2)?;
            if c < from { return None }
            let delta = b.u16(at + 16 + seg * 4 + i * 2)?;
            let spot = at + 16 + seg * 6 + i * 2;
            let range = b.u16(spot)?;
            if range == 0 { return Some((c + delta) & 0xffff) }
            let g = b.u16(spot + range + (c - from) * 2)?;
            return Some(if g != 0 { (g + delta) & 0xffff } else { 0 })
        }
        None
    }
}
fn w16(o: &mut [u8], at: usize, v: usize) { o[at..at + 2].copy_from_slice(&(v as u16).to_be_bytes()) }
fn w32(o: &mut [u8], at: usize, v: usize) { o[at..at + 4].copy_from_slice(&(v as u32).to_be_bytes()) }
/// Mac'in gömdüğü tipte bulunmayan, ekranın ise beklediği ölçü tablosu.
fn os2(b: Font, all: &Tables) -> Option<Vec<u8>> {
    let mut o = vec![0; 78];
    let h = all[b"hhea"].0;
    let (up, down) = (b.i16(h + 4)?, b.i16(h + 6)?);
    for (at, v) in [(4, 400), (6, 5), (62, 0x40), (64, 0xe000), (66, 0xe0ff), (68, up), (70, down), (74, up.max(0)), (76, (-down).max(0))] { w16(&mut o, at, v as usize) }
    Some(o)
}
/// Şekil numaraları korunur; kullanılmayan şekillerin çizimi ve yazıyla ilgisi olmayan tablolar atılır. `given`: harflerin hazır şekil numaraları.
pub fn subset(data: &[u8], chars: &[u32], given: Option<&BTreeMap<u32, usize>>) -> Option<Vec<u8>> {
    let b = Font(data);
    let all = b.tables()?;
    let find = if given.is_none() { Harita::new(b) } else { None };
    let (glyf, loca) = (all[b"glyf"].0, all[b"loca"].0);
    let long = b.i16(all[b"head"].0 + 50)? == 1;
    let count = b.u16(all[b"maxp"].0 + 4)?;
    let at = |i: usize| if long { b.u32(loca + i * 4) } else { b.u16(loca + i * 2).map(|v| v * 2) };
    let spot = |g: usize| -> Option<(usize, usize)> { let (a, z) = (at(g)?, at(g + 1)?); Some((glyf + a, z.checked_sub(a)?)) };
    let map: BTreeMap<u32, usize> = chars.iter().filter(|c| **c <= 0xffff).map(|&c| (c, match given { Some(g) => g.get(&c).copied().unwrap_or(0), None => find.map_or(0, |f| f.find(b, c)) })).filter(|x| x.1 > 0 && x.1 < count).collect();
    let mut keep: BTreeSet<usize> = map.values().copied().chain([0]).collect();
    let mut open: Vec<usize> = keep.iter().copied().collect();
    while let Some(g) = open.pop() {
        let (from, size) = spot(g)?;
        if size < 10 || b.i16(from)? >= 0 { continue }
        let mut p = from + 10;
        loop {
            let (flags, g) = (b.u16(p)?, b.u16(p + 2)?);
            if g < count && keep.insert(g) { open.push(g) }
            p += 4 + if flags & 1 != 0 { 4 } else { 2 } + if flags & 8 != 0 { 2 } else if flags & 0x40 != 0 { 4 } else if flags & 0x80 != 0 { 8 } else { 0 };
            if flags & 0x20 == 0 { break }
        }
    }
    let mut new_loca = vec![0; (count + 1) * 4];
    let mut shapes: Vec<u8> = vec![];
    for g in 0..count {
        w32(&mut new_loca, g * 4, shapes.len());
        if !keep.contains(&g) { continue }
        let (from, n) = spot(g)?;
        shapes.extend(data.get(from..from + n)?);
        shapes.resize(shapes.len().next_multiple_of(4), 0);
    }
    w32(&mut new_loca, count * 4, shapes.len());
    let segs: Vec<(usize, usize)> = map.iter().map(|(c, g)| (*c as usize, *g)).chain([(0xffff, 0)]).collect();
    let k = segs.len();
    let mut c = vec![0; 28 + k * 8];
    w16(&mut c, 2, 1); w16(&mut c, 4, 3); w16(&mut c, 6, 1); w32(&mut c, 8, 12);
    let pow = 1usize << k.ilog2();
    for (i, v) in [4, 16 + k * 8, 0, k * 2, pow * 2, k.ilog2() as usize, (k - pow) * 2].into_iter().enumerate() { w16(&mut c, 12 + i * 2, v) }
    for (i, &(ch, g)) in segs.iter().enumerate() { w16(&mut c, 26 + i * 2, ch); w16(&mut c, 28 + k * 2 + i * 2, ch); w16(&mut c, 28 + k * 4 + i * 2, if ch == 0xffff { 1 } else { g.wrapping_sub(ch) & 0xffff }) }
    let take = |n: &[u8; 4]| all.get(n).map(|t| data[t.0..t.0 + t.1].to_vec());
    let mut head = take(b"head")?;
    if head.len() < 54 { return None }
    w16(&mut head, 50, 1); w32(&mut head, 8, 0);
    let mut post = take(b"post").unwrap_or_default();
    post.resize(32, 0);
    w32(&mut post, 0, 0x30000);
    let extra = given.is_some();
    let out: Vec<(&[u8; 4], Vec<u8>)> = [(b"OS/2", take(b"OS/2").or_else(|| if extra { os2(b, &all) } else { None })), (b"cmap", Some(c)), (b"cvt ", take(b"cvt ")), (b"fpgm", take(b"fpgm")), (b"glyf", Some(shapes)), (b"head", Some(head)), (b"hhea", take(b"hhea")), (b"hmtx", take(b"hmtx")), (b"loca", Some(new_loca)), (b"maxp", take(b"maxp")), (b"name", take(b"name").or(extra.then(|| vec![0, 0, 0, 0, 0, 6]))), (b"post", Some(post)), (b"prep", take(b"prep"))].into_iter().filter_map(|(n, d)| Some((n, d?))).collect();
    let mut dir = vec![0; 12 + out.len() * 16];
    let p2 = 1usize << out.len().ilog2();
    w32(&mut dir, 0, 0x10000);
    for (i, v) in [out.len(), p2 * 16, out.len().ilog2() as usize, (out.len() - p2) * 16].into_iter().enumerate() { w16(&mut dir, 4 + i * 2, v) }
    let mut body = vec![];
    for (i, (n, mut d)) in out.into_iter().enumerate() {
        let (len, at) = (d.len(), dir.len() + body.len());
        d.resize(len.next_multiple_of(4), 0);
        let sum = d.chunks_exact(4).fold(0u32, |s, q| s.wrapping_add(u32::from_be_bytes(q.try_into().unwrap())));
        let p = 12 + i * 16;
        dir[p..p + 4].copy_from_slice(n);
        w32(&mut dir, p + 4, sum as usize); w32(&mut dir, p + 8, at); w32(&mut dir, p + 12, len);
        body.extend(d);
    }
    dir.extend(body);
    Some(dir)
}
