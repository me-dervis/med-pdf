//! İki sürümü karşılaştırır: metin sözcük sözcük, metni aynı kalan sayfalar görünüş olarak.
use crate::belge::{Belge, Bitmap, R, Rect, View};
use crate::duzen::len16;
use crate::ek::{Line, Report};
use crate::isler::{Env, Source, open};
use crate::tel::{Bytes, Edit, NewNote, Shape};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone)]
pub struct Word { pub text: String, pub page: usize, pub rect: Rect }
pub fn words(d: &Belge) -> R<Vec<Word>> {
    let mut out: Vec<Word> = vec![];
    for page in 0..d.page_count() {
        let mut fresh = true;
        for c in d.char_boxes(page)? {
            let r = c.rect;
            let apart = fresh || c.gap || { let n = &out[out.len() - 1].rect; r.y > n.y + n.h * 0.9 || r.y + r.h < n.y || r.w > 0.0 && (r.x > n.x + n.w + n.h || r.x < n.x) };
            if apart { out.push(Word { text: String::new(), page, rect: r }); fresh = false }
            let now = out.last_mut().unwrap();
            now.text += &c.c;
            let n = now.rect;
            let (x, y) = (n.x.min(r.x), n.y.min(r.y));
            now.rect = Rect { x, y, w: (n.x + n.w).max(r.x + r.w) - x, h: (n.y + n.h).max(r.y + r.h) - y };
        }
    }
    for w in &mut out { w.text = w.text.nfkc().collect() }
    Ok(out)
}
/// İlk `n` UTF-16 birimi.
pub fn head(s: &str, n: usize) -> String { let mut k = 0; s.chars().take_while(|c| { k += c.len_utf16(); k <= n }).collect() }
fn said(w: &[Word]) -> String { w.iter().map(|x| x.text.as_str()).collect::<Vec<_>>().join(" ") }
fn short(w: &[Word]) -> String { let t = said(w); if len16(&t) > 160 { format!("{}…", head(&t, 157)) } else { t } }
/// Aynı satırdaki sözcükler tek dikdörtgen olur.
fn rows(w: &[Word]) -> Vec<(usize, Vec<Rect>)> {
    let mut out: Vec<(usize, Vec<Rect>)> = vec![];
    for Word { page, rect: r, .. } in w {
        if out.last().is_none_or(|o| o.0 != *page) { out.push((*page, vec![])) }
        let list = &mut out.last_mut().unwrap().1;
        match list.last_mut() {
            Some(l) if (l.y + l.h / 2.0 - r.y - r.h / 2.0).abs() < l.h.max(r.h) * 0.6 && r.x >= l.x => { let (y, b) = (l.y.min(r.y), (l.y + l.h).max(r.y + r.h)); *l = Rect { x: l.x, y, w: r.x + r.w - l.x, h: b - y } }
            _ => list.push(*r)
        }
    }
    out
}

/// Birbirinin yerine geçen aralıklar; dışında kalanlar iki dizide aynıdır.
#[derive(Clone, Debug, PartialEq)]
pub struct Hunk { pub a: (usize, usize), pub b: (usize, usize) }
const SMALL: usize = 4_000_000;
pub fn diff(a: &[&str], b: &[&str]) -> Vec<Hunk> {
    let mut ids: HashMap<&str, u32> = HashMap::new();
    let mut number = |l: &[&'_ str]| -> Vec<u32> { l.iter().map(|w| { let n = ids.len() as u32; *ids.entry(unsafe { std::mem::transmute::<&str, &str>(*w) }).or_insert(n) }).collect() };
    let (a, b) = (number(a), number(b));
    let mut out: Vec<Hunk> = vec![];
    let mut add = |a0: usize, a1: usize, b0: usize, b1: usize| {
        if a0 == a1 && b0 == b1 { return }
        // Tek ortak sözcükle ayrılan değişiklikler birlikte daha kolay okunur.
        if let Some(l) = out.last_mut() && a0 - l.a.1 == b0 - l.b.1 && a0 - l.a.1 <= 1 && (a0 == l.a.1 || a0 < a1 && b0 < b1 && l.a.0 < l.a.1 && l.b.0 < l.b.1) { l.a.1 = a1; l.b.1 = b1 } else { out.push(Hunk { a: (a0, a1), b: (b0, b1) }) }
    };
    let mut todo = vec![(0, a.len(), 0, b.len())];
    while let Some((mut a0, mut a1, mut b0, mut b1)) = todo.pop() {
        while a0 < a1 && b0 < b1 && a[a0] == b[b0] { a0 += 1; b0 += 1 }
        while a1 > a0 && b1 > b0 && a[a1 - 1] == b[b1 - 1] { a1 -= 1; b1 -= 1 }
        if a0 == a1 || b0 == b1 { add(a0, a1, b0, b1); continue }
        if (a1 - a0) * (b1 - b0) <= SMALL { exact(&a, &b, (a0, a1, b0, b1), &mut add); continue }
        let marks = anchors(&a, &b, (a0, a1, b0, b1));
        if marks.is_empty() { add(a0, a1, b0, b1); continue }
        let (mut x, mut y, mut parts) = (a0, b0, vec![]);
        for (i, j) in marks { parts.push((x, i, y, j)); x = i; y = j }
        parts.push((x, a1, y, b1));
        // İlk aralık önce işlensin: liste sondan alınır.
        todo.extend(parts.into_iter().rev());
    }
    out
}
type Aralik = (usize, usize, usize, usize);
/// İki yanda da bir kez geçen üç sözcüklük diziler; sırası bozulmayan en uzun seçim.
fn anchors(a: &[u32], b: &[u32], (a0, a1, b0, b1): Aralik) -> Vec<(usize, usize)> {
    let once = |w: &[u32], from: usize, to: usize| { let mut m: HashMap<[u32; 3], Option<usize>> = HashMap::new(); for i in from..to.saturating_sub(2) { m.entry([w[i], w[i + 1], w[i + 2]]).and_modify(|v| *v = None).or_insert(Some(i)); } m };
    let (left, right) = (once(a, a0, a1), once(b, b0, b1));
    let pairs: Vec<(usize, usize)> = (a0 + 1..a1.saturating_sub(2)).filter_map(|i| { let k = [a[i], a[i + 1], a[i + 2]]; left[&k]?; let j = (*right.get(&k)?)?; (j > b0).then_some((i, j)) }).collect();
    let (mut ends, mut before): (Vec<usize>, Vec<Option<usize>>) = (vec![], vec![]);
    for (n, (_, j)) in pairs.iter().enumerate() {
        let lo = ends.partition_point(|e| pairs[*e].1 < *j);
        before.push(lo.checked_sub(1).map(|k| ends[k]));
        if lo < ends.len() { ends[lo] = n } else { ends.push(n) }
    }
    let (mut out, mut n) = (vec![], ends.last().copied());
    while let Some(k) = n { out.push(pairs[k]); n = before[k] }
    out.reverse();
    out
}
fn exact(a: &[u32], b: &[u32], (a0, a1, b0, b1): Aralik, add: &mut impl FnMut(usize, usize, usize, usize)) {
    let (n, m) = (a1 - a0, b1 - b0);
    let mut t = vec![0u32; (n + 1) * (m + 1)];
    for i in (0..n).rev() { for j in (0..m).rev() { t[i * (m + 1) + j] = if a[a0 + i] == b[b0 + j] { t[(i + 1) * (m + 1) + j + 1] + 1 } else { t[(i + 1) * (m + 1) + j].max(t[i * (m + 1) + j + 1]) } } }
    let (mut i, mut j, mut x, mut y) = (0, 0, 0, 0);
    while i < n && j < m {
        if a[a0 + i] == b[b0 + j] { add(a0 + x, a0 + i, b0 + y, b0 + j); i += 1; j += 1; x = i; y = j }
        else if t[(i + 1) * (m + 1) + j] >= t[i * (m + 1) + j + 1] { i += 1 } else { j += 1 }
    }
    add(a0 + x, a1, b0 + y, b1);
}

const LIMIT: usize = 1000;
#[derive(Serialize)]
pub struct Sonuc { pub report: Report, pub marked: Option<Bytes> }
pub fn compare(env: &Env, older: Source, newer: Source, look: bool, mark: bool) -> R<Sonuc> {
    let (a, b) = (open(env.m, older.bytes.0, &older.password)?, open(env.m, newer.bytes.0, &newer.password)?);
    env.progress("Metin karşılaştırılıyor", 10.0);
    let (wa, wb) = (words(&a)?, words(&b)?);
    let texts = |w: &[Word]| -> Vec<String> { w.iter().map(|x| x.text.clone()).collect() };
    let (ta, tb) = (texts(&wa), texts(&wb));
    let hunks = diff(&ta.iter().map(String::as_str).collect::<Vec<_>>(), &tb.iter().map(String::as_str).collect::<Vec<_>>());
    let mut lines: Vec<(usize, Line)> = vec![];
    let mut notes: Vec<NewNote> = vec![];
    let (mut adds, mut cuts, mut swaps, mut looks) = (0, 0, 0, 0);
    let mut unseen: Vec<String> = vec![];
    let (mut ha, mut hb) = (HashSet::new(), HashSet::new());
    let line = |text: String, page: usize, state: Option<&'static str>| (page, Line { text, page: Some(page as i64), state });
    for h in &hunks {
        let (old, now) = (&wa[h.a.0..h.a.1], &wb[h.b.0..h.b.1]);
        ha.extend(old.iter().map(|w| w.page)); hb.extend(now.iter().map(|w| w.page));
        let near = now.first().or(wb.get(h.b.0)).or_else(|| wb.get(h.b.0.checked_sub(1)?));
        let page = near.map_or_else(|| old.first().map_or(0, |w| w.page).min(b.page_count() - 1), |w| w.page);
        let (text, state) = if old.is_empty() { adds += 1; (format!("Eklendi: “{}”", short(now)), "ok") } else if now.is_empty() { cuts += 1; (format!("Silindi: “{}”", short(old)), "bad") } else { swaps += 1; (format!("“{}” yerine “{}”", short(old), short(now)), "info") };
        lines.push(line(text, page, Some(state)));
        if !mark || notes.len() > LIMIT * 2 { continue }
        for (page, rects) in rows(now) { notes.push(NewNote { page, color: if old.is_empty() { [150, 220, 150] } else { [255, 214, 90] }, shape: Shape::Highlight { rects } }) }
        if !old.is_empty() {
            let (x, y, h) = near.map_or((20.0, 20.0, 12.0), |w| (if !now.is_empty() || h.b.0 < wb.len() { w.rect.x } else { w.rect.x + w.rect.w }, w.rect.y, w.rect.h));
            notes.push(NewNote { page, color: [200, 40, 30], shape: Shape::Caret { x, y, h, text: format!("{}: {}", if now.is_empty() { "Silindi" } else { "Eskisi" }, head(&said(old), 2000)) } });
        }
    }
    // Sayfa eşleri, aynı kalan sözcüklerin çoğunluğundan bulunur; metin yoksa sıra numarası kullanılır.
    if look {
        let mut votes: HashMap<usize, Vec<(usize, usize)>> = HashMap::new();
        let (mut i, mut j) = (0, 0);
        let end = Hunk { a: (wa.len(), 0), b: (0, 0) };
        for h in hunks.iter().chain([&end]) {
            while i < h.a.0 { let v = votes.entry(wb[j].page).or_default(); let p = wa[i].page; match v.iter_mut().find(|x| x.0 == p) { Some(x) => x.1 += 1, None => v.push((p, 1)) } i += 1; j += 1 }
            i = h.a.1; j = h.b.1;
        }
        let pages = |w: &[Word]| w.iter().map(|x| x.page).collect::<HashSet<_>>();
        let (pa, pb) = (pages(&wa), pages(&wb));
        // Yazısız sayfalar: sayıları aynıysa sırayla, değilse sayfa numarasıyla eşlenir.
        let ma: Vec<usize> = (0..a.page_count()).filter(|i| !pa.contains(i)).collect();
        let mb: Vec<usize> = (0..b.page_count()).filter(|i| !pb.contains(i)).collect();
        let twin = |p: usize| if ma.len() == mb.len() { mb.iter().position(|x| *x == p).map(|k| ma[k]) } else { ma.contains(&p).then_some(p) };
        let mut met = HashSet::new();
        for p in 0..b.page_count() {
            if p % 10 == 0 { env.progress(&format!("{}. sayfanın görünüşü", p + 1), 20.0 + 75.0 * p as f64 / b.page_count() as f64) }
            let pair = votes.get(&p).and_then(|v| v.iter().rev().max_by_key(|x| x.1)).map(|x| x.0).or_else(|| if pb.contains(&p) { None } else { twin(p) });
            let Some(pair) = pair else { if !pb.contains(&p) { lines.push(line("Yazısız sayfanın eski sürümde karşılığı yok".into(), p, None)); looks += 1 } continue };
            met.insert(pair);
            if ha.contains(&pair) || hb.contains(&p) { unseen.push((p + 1).to_string()); continue }
            let (x, y) = (a.render(pair, 0.75, View::default())?, b.render(p, 0.75, View::default())?);
            if (x.width - y.width).abs() > 2 || (x.height - y.height).abs() > 2 { lines.push(line("Sayfa boyutu değişmiş".into(), p, None)); looks += 1; continue }
            let Some(s) = changed(&x, &y) else { continue };
            looks += 1;
            lines.push(line("Görünüşü değişmiş (resim, çizim, renk ya da yazı biçimi)".into(), p, None));
            if mark { notes.push(NewNote { page: p, color: [200, 40, 30], shape: Shape::Rect { rect: Rect { x: s.x / 0.75, y: s.y / 0.75, w: s.w / 0.75, h: s.h / 0.75 }, width: 1.5 } }) }
        }
        for q in ma.iter().filter(|q| !met.contains(*q)) { let p = *q.min(&(b.page_count() - 1)); lines.push(line(format!("Eski sürümün yazısız {}. sayfası yeni belgede yok", q + 1), p, Some("bad"))); looks += 1 }
    }
    lines.sort_by_key(|x| x.0);
    let n = lines.len();
    let say = |text: String, state: Option<&'static str>| Line { text, page: None, state };
    let mut top = vec![say(format!("Eski: {}, {} sayfa. Yeni: {}, {} sayfa.", older.name, a.page_count(), newer.name, b.page_count()), None)];
    if wa.is_empty() || wb.is_empty() { top.push(say(format!("{} seçilebilir yazı yok; önce yazıları tanıtırsan metin de karşılaştırılır.", if wa.is_empty() && wb.is_empty() { "İki belgede de" } else if wa.is_empty() { "Eski belgede" } else { "Yeni belgede" }), Some("bad"))) }
    if n > 0 { top.push(say(format!("{swaps} değişen, {adds} eklenen, {cuts} silinen yer{}", if look { format!("; {looks} sayfada görünüş farkı") } else { String::new() }), None)) }
    if !unseen.is_empty() { top.push(say(format!("Yazısı değişen sayfalarda resim ve çizimler karşılaştırılmadı, gözle bak: {}{}", unseen[..unseen.len().min(40)].join(", "), if unseen.len() > 40 { "…" } else { "" }), None)) }
    if n > LIMIT { top.push(say(format!("İlk {LIMIT} fark gösteriliyor"), None)) }
    let marked = if mark && !notes.is_empty() { env.progress("İşaretli kopya hazırlanıyor", 96.0); b.edit(&Edit::Notes { notes, author: String::new() })?; Some(Bytes(b.save(false)?)) } else { None };
    top.extend(lines.into_iter().take(LIMIT).map(|x| x.1));
    Ok(Sonuc { report: Report { title: if n > 0 { format!("{n} fark bulundu") } else { "Fark bulunamadı".into() }, lines: top, text: None }, marked })
}
/// Belirgin biçimde farklı noktaları saran alan. Kenar yumuşatmasından doğan tek tük noktalar sayılmaz.
fn changed(x: &Bitmap, y: &Bitmap) -> Option<Rect> {
    let (w, h) = (x.width.min(y.width) as usize, x.height.min(y.height) as usize);
    const S: usize = 4;
    let mut at: Option<(usize, usize, usize, usize)> = None;
    for v in (0..(h + 1).saturating_sub(S)).step_by(S) { for u in (0..(w + 1).saturating_sub(S)).step_by(S) {
        let n = (v..v + S).flat_map(|q| (u..u + S).map(move |p| (p, q))).filter(|(p, q)| { let (i, j) = ((q * x.width as usize + p) * 4, (q * y.width as usize + p) * 4); (0..3).any(|k| x.data[i + k].abs_diff(y.data[j + k]) > 48) }).count();
        if n >= 4 { at = Some(at.map_or((u, v, u + S, v + S), |(l, t, r, b)| (l.min(u), t.min(v), r.max(u + S), b.max(v + S)))) }
    } }
    at.map(|(l, t, r, b)| Rect { x: l as f64, y: t as f64, w: (r - l) as f64, h: (b - t) as f64 })
}
/// Sıralı ve yinelenmeyen sayfa numaraları.
pub fn unique(v: impl IntoIterator<Item = usize>) -> Vec<usize> { v.into_iter().collect::<BTreeSet<_>>().into_iter().collect() }

#[cfg(test)]
mod tests {
    use super::*;
    fn d(a: &str, b: &str) -> Vec<Hunk> { diff(&a.split(' ').collect::<Vec<_>>(), &b.split(' ').collect::<Vec<_>>()) }
    #[test] fn finds_the_changed_words() { assert_eq!(d("a b c d e", "a b x d e"), [Hunk { a: (2, 3), b: (2, 3) }]); assert_eq!(d("a b", "a b"), []); assert_eq!(d("a b c", "a c"), [Hunk { a: (1, 2), b: (1, 1) }]) }
    #[test] fn long_texts_split_at_common_phrases() {
        let a: Vec<String> = (0..5000).map(|i| format!("s{i}")).collect();
        let mut b = a.clone(); b[100] = "x".into(); b.remove(4000);
        let r = |l: &[String]| -> Vec<Hunk> { diff(&a.iter().map(String::as_str).collect::<Vec<_>>(), &l.iter().map(String::as_str).collect::<Vec<_>>()) };
        assert_eq!(r(&b), [Hunk { a: (100, 101), b: (100, 101) }, Hunk { a: (4000, 4001), b: (4000, 4000) }]);
    }
}
