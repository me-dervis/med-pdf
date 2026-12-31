//! Mac'te kaydedilen Türkçe PDF'lerde noktalı "i"nin adı yazmaz; harf başka bir işaret diye okunur. Harf, gömülü yazı tipindeki çizimine bakılarak tanınır.
use crate::altkume::{Font, Harita, subset};
use crate::belge::Belge;
use crate::pdfium::H;
use sha1::Digest;
use std::collections::{BTreeMap, HashMap, HashSet};

type Box4 = [f64; 4];
#[derive(Clone, Copy)]
pub struct Dotted { pub code: u32, pub width: f64, pub boxed: Box4 }

/// Şeklin çizgi kümelerinin sınırları. Ölçeklenmiş birleşik şekiller okunmaz.
fn contours(b: &Font, glyf: usize, spot: &dyn Fn(usize) -> Option<(usize, usize)>, g: usize, deep: usize, most: usize) -> Option<Vec<[i32; 4]>> {
    let (from, to) = spot(g)?;
    if to < from + 10 || deep > 4 { return None }
    let mut p = glyf + from;
    let n = b.i16(p)?;
    p += 10;
    if n < 0 {
        let mut out = vec![];
        loop {
            let (flags, part) = (b.u16(p)?, b.u16(p + 2)?);
            p += 4;
            if flags & 0xc8 != 0 || flags & 2 == 0 { return None }
            let (dx, dy) = if flags & 1 != 0 { (b.i16(p)?, b.i16(p + 2)?) } else { (b.u8(p)? as i8 as i32, b.u8(p + 1)? as i8 as i32) };
            p += if flags & 1 != 0 { 4 } else { 2 };
            out.extend(contours(b, glyf, spot, part, deep + 1, most)?.into_iter().map(|x| [x[0] + dx, x[1] + dy, x[2] + dx, x[3] + dy]));
            if flags & 0x20 == 0 { return Some(out) }
        }
    }
    let n = n as usize;
    if n == 0 || n > most { return None }
    let ends = (0..n).map(|i| b.u16(p + i * 2)).collect::<Option<Vec<_>>>()?;
    p += n * 2;
    p += 2 + b.u16(p)?;
    let count = ends[n - 1] + 1;
    let mut flags = vec![];
    while flags.len() < count { let f = b.u8(p)?; p += 1; flags.push(f); if f & 8 != 0 { for _ in 0..b.u8(p)? { flags.push(f) } p += 1 } }
    flags.truncate(count);
    let mut axis = |short: u8, same: u8| -> Option<Vec<i32>> {
        let mut v = 0;
        flags.iter().map(|f| { if f & short != 0 { let d = b.u8(p)? as i32; p += 1; v += if f & same != 0 { d } else { -d } } else if f & same == 0 { v += b.i16(p)?; p += 2 } Some(v) }).collect()
    };
    let (x, y) = (axis(2, 16)?, axis(4, 32)?);
    (0..n).map(|i| { let s = if i > 0 { ends[i - 1] + 1 } else { 0 }; let (a, c) = (x.get(s..=ends[i])?, y.get(s..=ends[i])?); Some([*a.iter().min()?, *c.iter().min()?, *a.iter().max()?, *c.iter().max()?]) }).collect()
}
/// Taban çizgisinde duran bir gövde ve üstünde ayrı, yuvarlak ya da kare bir nokta.
fn is_dotted(c: &[[i32; 4]], em: f64) -> bool {
    if c.len() != 2 { return false }
    let (stem, dot) = if c[0][1] < c[1][1] { (c[0], c[1]) } else { (c[1], c[0]) };
    let (stem, dot) = (stem.map(f64::from), dot.map(f64::from));
    let (w, h) = (dot[2] - dot[0], dot[3] - dot[1]);
    let middle = |b: Box4| (b[0] + b[2]) / 2.0;
    stem[1].abs() < 0.03 * em && stem[3] > 0.35 * em && stem[3] < 0.62 * em && dot[1] > stem[3] && dot[3] < 0.9 * em && h > 0.05 * em && h < 0.2 * em && w / h > 0.75 && w / h < 1.4 && (middle(stem) - middle(dot)).abs() < 0.12 * em && stem[2] - stem[0] < 0.45 * em
}
/// Harf numarasını şekle bağlayan küçük tablo (biçim 0 ya da 6).
fn codes(b: &Font, at: usize) -> Option<Vec<(usize, usize)>> {
    for i in 0..b.u16(at + 2)? {
        let p = at + 4 + i * 8;
        if b.u16(p)? != 1 { continue }
        let t = at + b.u32(p + 4)?;
        match b.u16(t)? {
            0 => return (0..256).map(|c| Some((c, b.u8(t + 6 + c)? as usize))).collect(),
            6 => { let first = b.u16(t + 6)?; return (0..b.u16(t + 8)?).map(|k| Some((first + k, b.u16(t + 10 + k * 2)?))).collect() }
            _ => {}
        }
    }
    Some(vec![])
}
pub fn read_dotted(data: &[u8]) -> Option<Dotted> {
    let b = Font(data);
    let t = b.tables()?;
    let [head, hhea, hmtx, loca, glyf] = [b"head", b"hhea", b"hmtx", b"loca", b"glyf"].map(|k| t[k].0);
    let em = b.u16(head + 18)? as f64;
    let long = b.i16(head + 50)? == 1;
    let count = b.u16(t[b"maxp"].0 + 4)?;
    let spot = |g: usize| if g >= count { Some((0, 0)) } else if long { Some((b.u32(loca + g * 4)?, b.u32(loca + g * 4 + 4)?)) } else { Some((b.u16(loca + g * 2)? * 2, b.u16(loca + g * 2 + 2)? * 2)) };
    for (code, g) in codes(&b, t[b"cmap"].0)? {
        if g == 0 || code <= 32 || code > 255 || code == 0x69 { continue }
        let Some(c) = contours(&b, glyf, &spot, g, 0, 4) else { continue };
        if !is_dotted(&c, em) { continue }
        let last = b.u16(hhea + 34)?.checked_sub(1)?;
        let side = |k: usize, max: bool| { let it = c.iter().map(|x| x[k]); (if max { it.max() } else { it.min() }).unwrap() as f64 / em };
        return Some(Dotted { code: code as u32, width: b.u16(hmtx + g.min(last) * 4)? as f64 / em, boxed: [side(0, false), side(1, false), side(2, true), side(3, true)] });
    }
    None
}

/// Harfin sayfada kapladığı yer, verilen çizimin kaplayacağı yere uyuyor mu?
fn fits(d: &Belge, tp: H, i: i32, b4: Box4, slack: f64) -> bool {
    let m = d.m;
    let (mut x, mut y, mut k, mut s) = (0.0, 0.0, [0f32; 6], [0f64; 4]);
    unsafe {
        if (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y) == 0 || (m.FPDFText_GetMatrix)(tp, i, k.as_mut_ptr()) == 0 { return false }
        let size = (m.FPDFText_GetFontSize)(tp, i);
        let [l, r, b, t] = &mut s;
        if (m.FPDFText_GetCharBox)(tp, i, l, r, b, t) == 0 { return false }
        let [a, b, e, f] = [k[0], k[1], k[2], k[3]].map(f64::from);
        let seen = [s[0], s[2], s[1], s[3]];
        let at = [(b4[0], b4[1]), (b4[2], b4[1]), (b4[0], b4[3]), (b4[2], b4[3])].map(|(u, v)| (x + (a * u + e * v) * size, y + (b * u + f * v) * size));
        let lo = |g: fn(&(f64, f64)) -> f64| at.iter().map(g).fold(f64::INFINITY, f64::min);
        let hi = |g: fn(&(f64, f64)) -> f64| at.iter().map(g).fold(f64::NEG_INFINITY, f64::max);
        let want = [lo(|q| q.0), lo(|q| q.1), hi(|q| q.0), hi(|q| q.1)];
        want.iter().zip(seen).all(|(v, s)| (v - s).abs() < slack * size * a.hypot(b).max(e.hypot(f)) + 0.02)
    }
}
fn around(c: &[[i32; 4]], em: f64) -> Box4 { let mut o = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY]; for b in c { for k in 0..2 { o[k] = o[k].min(b[k] as f64 / em); o[k + 2] = o[k + 2].max(b[k + 2] as f64 / em) } } o }
/// Tanıdık bir yazı tipinde harfin çizimi: kaç çizgi kümesi var, ne kadar yer kaplıyor.
fn known(c: char) -> Option<(usize, Box4)> {
    let b = Font(crate::yaz::REGULAR);
    let t = b.tables()?;
    let [head, loca, glyf] = [b"head", b"loca", b"glyf"].map(|k| t[k].0);
    let long = b.i16(head + 50)? == 1;
    let at = |g: usize| if long { b.u32(loca + g * 4) } else { b.u16(loca + g * 2).map(|v| v * 2) };
    let l = contours(&b, glyf, &|g| Some((at(g)?, at(g + 1)?)), Harita::new(b)?.find(b, c as u32), 0, 40)?;
    Some((l.len(), around(&l, b.u16(head + 18)? as f64)))
}
/// Adı yazılmamış öteki harfler (formüllerdeki küçük rakamlar): hangi harf olduğu bilinmez, belgenin kendi çizimiyle gösterilir.
#[derive(Default)]
pub struct Drawn { /// Adı yazılmamış numaralar; ötekiler yalnızca numarasıyla yazılabilir.
    pub unnamed: HashSet<u32>, pub widths: HashMap<u32, f64>, pub boxes: HashMap<u32, Box4>, pub family: String, pub data: Vec<u8> }
/// Metin kutusunda bu harfler, numaraları bu değere eklenmiş özel işaretlerdir.
pub const DRAWN: u32 = 0xe000;
/// Belgenin kendi çizimiyle gösterilen harfin numarası.
pub fn drawn_code(c: char) -> Option<u32> { (c as u32).checked_sub(DRAWN) }
pub fn read_drawn(d: &Belge, font: H, data: &[u8], dot: Option<Dotted>) -> Option<Drawn> {
    let m = d.m;
    let b = Font(data);
    let t = b.tables()?;
    let list = codes(&b, t[b"cmap"].0)?;
    // Yalnızca Mac'in 33'ten başlayıp aralıksız numara verdiği tipler; ötekilerde numara harfin kendisidir.
    if list.first()?.0 != 33 || list.iter().any(|x| x.1 == 0) || b.u16(t[b"cmap"].0 + 2)? != 1 { return None }
    let [head, hhea, hmtx, loca, glyf] = [b"head", b"hhea", b"hmtx", b"loca", b"glyf"].map(|k| t[k].0);
    let em = b.u16(head + 18)? as f64;
    let long = b.i16(head + 50)? == 1;
    let at = |g: usize| if long { b.u32(loca + g * 4) } else { b.u16(loca + g * 2).map(|v| v * 2) };
    let last = b.u16(hhea + 34)?.checked_sub(1)?;
    let mut out = Drawn::default();
    let mut glyphs = BTreeMap::new();
    for (code, g) in list {
        let c = code as u32;
        if code > 255 || dot.is_some_and(|x| x.code == c) || at(g + 1)? < at(g)? + 10 { continue }
        let Some(want) = contours(&b, glyf, &|q| Some((at(q)?, at(q + 1)?)), g, 0, 40) else { continue };
        let boxed = around(&want, em);
        out.boxes.insert(c, boxed);
        out.widths.insert(c, b.u16(hmtx + g.min(last) * 4)? as f64 / em);
        glyphs.insert(DRAWN + c, g);
        // Motor çizimi yazı boyuna oranla verir. Adı yazılmış bir harfte PDFium o adı taşıyan numaranın çizimini verir; aynı çizim geliyorsa bu numaranın adı yoktur.
        let mut seen = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        unsafe {
            let path = (m.FPDFFont_GetGlyphPath)(font, c, 1000.0);
            let n = if path.is_null() { 0 } else { (m.FPDFGlyphPath_CountGlyphSegments)(path) };
            if n <= 0 { continue }
            for i in 0..n {
                let (mut x, mut y) = (0f32, 0f32);
                if (m.FPDFPathSegment_GetPoint)((m.FPDFGlyphPath_GetGlyphPathSegment)(path, i), &mut x, &mut y) == 0 { (x, y) = (0.0, 0.0) }
                let (x, y) = (x as f64, y as f64);
                seen = [seen[0].min(x), seen[1].min(y), seen[2].max(x), seen[3].max(y)];
            }
        }
        if (0..4).any(|k| (seen[k] - boxed[k]).abs() >= 0.006) { continue }
        // Numarası rastlantıyla kendi harfine denk gelen harf ("N" gibi) olağan bir harftir.
        if let Some((n, like)) = Some(c as u8 as char).filter(char::is_ascii_alphabetic).and_then(known) && n == want.len() && (like[1] - boxed[1]).abs() < 0.06 && (like[3] - boxed[3]).abs() < 0.1 && (like[2] - like[0] - boxed[2] + boxed[0]).abs() < 0.2 { continue }
        out.unnamed.insert(c);
    }
    if glyphs.is_empty() { return None }
    out.data = subset(data, &glyphs.keys().copied().collect::<Vec<_>>(), Some(&glyphs))?;
    out.family = format!("belge-{}", sha1::Sha1::digest(&out.data)[..8].iter().map(|b| format!("{b:02x}")).collect::<String>());
    Some(out)
}
/// Harfin satırda ilerlettiği yol; yerleri birbirine benzeyen harfleri (𝐻 ile 𝐾) ayırır.
fn advances(d: &Belge, tp: H, i: i32, width: f64) -> bool {
    let (mut k, mut r) = ([0f32; 6], [0f32; 4]);
    unsafe {
        if (d.m.FPDFText_GetMatrix)(tp, i, k.as_mut_ptr()) == 0 { return false }
        let [a, b, e, f] = [k[0], k[1], k[2], k[3]].map(|v| v as f64);
        if b.abs() > 0.01 * a.abs() || e.abs() > 0.4 * f.abs() { return true }
        let size = (d.m.FPDFText_GetFontSize)(tp, i) * a.abs();
        (d.m.FPDFText_GetLooseCharBox)(tp, i, r.as_mut_ptr()) != 0 && ((r[2] as f64 - r[0] as f64) / size - width).abs() < 0.004
    }
}
/// PDFium'un yeniden yazamadığı matematik harflerinin (𝐸, 𝑚) belgedeki numaraları, nesne nesne ve sırasıyla.
pub fn math_codes(d: &Belge, tp: H) -> HashMap<H, Vec<Option<u32>>> {
    let m = d.m;
    let mut out: HashMap<H, Vec<Option<u32>>> = HashMap::new();
    unsafe {
        for i in 0..(m.FPDFText_CountChars)(tp) {
            let c = (m.FPDFText_GetUnicode)(tp, i);
            if c < 0x10000 && !(0xd800..=0xdbff).contains(&c) { continue }
            let o = (m.FPDFText_GetTextObject)(tp, i);
            if o.is_null() { continue }
            let hit: Vec<u32> = d.drawn((m.FPDFTextObj_GetFont)(o)).map_or(vec![], |own| own.boxes.iter().filter(|(c, b)| fits(d, tp, i, **b, 0.012) && advances(d, tp, i, own.widths[*c].max(b[2]) - b[0].min(0.0))).map(|x| *x.0).collect());
            out.entry(o).or_default().push(if hit.len() == 1 { Some(hit[0]) } else { None });
        }
    }
    out
}
/// Yanlış okunan harflerin sıra numaraları.
pub fn mended(d: &Belge, tp: H) -> HashSet<i32> {
    let m = d.m;
    let mut out = HashSet::new();
    let (mut last, mut now): (H, Option<Dotted>) = (std::ptr::null_mut(), None);
    unsafe {
        for i in 0..(m.FPDFText_CountChars)(tp) {
            let c = (m.FPDFText_GetUnicode)(tp, i);
            if c <= 32 || c > 255 { continue }
            let o = (m.FPDFText_GetTextObject)(tp, i);
            if o.is_null() { continue }
            if o != last { last = o; now = d.dotted((m.FPDFTextObj_GetFont)(o)) }
            // Aynı işaret belgede gerçekten de geçebilir; harfin kapladığı yer "i"ninkine uyuyorsa "i"dir.
            if now.is_some_and(|n| n.code == c && fits(d, tp, i, n.boxed, 0.05)) { out.insert(i); }
        }
    }
    out
}
/// Okunan yazıdaki yanlış işaretleri düzeltir. `list`: yazının harfleri (numara, yanlış mı), sırasıyla.
pub fn mend(text: String, list: &[(u32, bool)]) -> String {
    if !list.iter().any(|l| l.1) { return text }
    let mut k = 0;
    text.chars().map(|c| {
        if crate::ara::blank(c) { return c }
        // PDFium metne harf ekleyip çıkarabilir; sıra birkaç harf içinde yeniden bulunur.
        for j in k..(k + 4).min(list.len()) { if list[j].0 == c as u32 { k = j + 1; return if list[j].1 { 'i' } else { c } } }
        c
    }).collect()
}
/// Yazı nesnelerinin metni.
pub struct ObjectTexts<'a> { d: &'a Belge, tp: H, lists: HashMap<H, Vec<(u32, bool)>> }
pub fn object_texts(d: &Belge, tp: H) -> ObjectTexts<'_> {
    let fix = mended(d, tp);
    let mut lists: HashMap<H, Vec<(u32, bool)>> = HashMap::new();
    if !fix.is_empty() { unsafe { for i in 0..(d.m.FPDFText_CountChars)(tp) { let (o, c) = ((d.m.FPDFText_GetTextObject)(tp, i), (d.m.FPDFText_GetUnicode)(tp, i)); if !o.is_null() && c > 32 { lists.entry(o).or_default().push((c, fix.contains(&i))) } } } }
    lists.retain(|_, l| l.iter().any(|x| x.1));
    ObjectTexts { d, tp, lists }
}
impl ObjectTexts<'_> {
    /// Nesnenin metni ve içinde düzeltilen harf olup olmadığı.
    pub fn read(&self, obj: H) -> (String, bool) {
        let t = self.d.read16(|b, n| unsafe { (self.d.m.FPDFTextObj_GetText)(obj, self.tp, b, n) });
        match self.lists.get(&obj) { Some(l) => (mend(t, l), true), None => (t, false) }
    }
}
