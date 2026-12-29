//! Yazı arama: aksan, büyük harf, tam sözcük ve yakınlık seçenekleri. Yazı UTF-16 birimleriyle tutulur ki PDFium'un harf sıraları bozulmasın.
use serde::Deserialize;
use unicode_general_category::{GeneralCategory as G, get_general_category};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FindOptions { pub match_case: bool, pub accents: bool, pub word: bool, pub near: bool }
pub const MAX_HITS: usize = 2000;
const NEAR: i64 = 10;
/// JS'in `\s` ve `trim` ile boşluk saydığı harfler.
pub fn blank(c: char) -> bool { matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}') }
pub fn mark(c: char) -> bool { matches!(get_general_category(c), G::NonspacingMark | G::SpacingMark | G::EnclosingMark) }
fn letter(c: Option<&u16>) -> bool {
    c.and_then(|&c| char::from_u32(c as u32)).is_some_and(|c| matches!(get_general_category(c), G::UppercaseLetter | G::LowercaseLetter | G::TitlecaseLetter | G::ModifierLetter | G::OtherLetter | G::DecimalNumber | G::LetterNumber | G::OtherNumber))
}
/// Karşılaştırılacak yazı ve her biriminin özgün yazıdaki yeri.
fn fold(text: &[u16], o: &FindOptions) -> (Vec<u16>, Vec<usize>) {
    let (mut t, mut map) = (Vec::with_capacity(text.len()), Vec::with_capacity(text.len()));
    const SPACE: u16 = 32;
    let mut i = 0;
    while i < text.len() {
        let at = i;
        let c = match char::decode_utf16(text[i..].iter().copied().take(2)).next().unwrap() { Ok(c) => c, Err(_) => { t.push(text[i]); map.push(at); i += 1; continue } };
        i += c.len_utf16();
        if c == '\u{ad}' || c == '\0' { continue }
        // Satır sonunda bölünmüş sözcük tek sözcük sayılır.
        if c == '\u{2}' || c == '\u{fffe}' { while i < text.len() && char::from_u32(text[i] as u32).is_some_and(blank) { i += 1 } continue }
        if blank(c) { if t.last().is_none_or(|&x| x == SPACE) { continue } t.push(SPACE); map.push(at); continue }
        let mut s: String = std::iter::once(c).nfkc().collect();
        if !o.match_case { s = if s.contains(['I', 'ı', 'İ']) { "i".into() } else { s.to_lowercase() } }
        if !o.accents { s = s.nfd().filter(|&c| !mark(c)).collect::<String>().replacen('ı', "i", 1) }
        for u in s.encode_utf16() { t.push(u); map.push(at) }
    }
    (t, map)
}
/// Bulunan yerler. Yakınlık aramasında bir sonuç birden çok parçadan oluşur.
pub fn find_all(text: &[u16], query: &str, o: &FindOptions, max: usize) -> Vec<Vec<(usize, usize)>> {
    let q = fold(&query.trim_matches(blank).encode_utf16().collect::<Vec<_>>(), o).0;
    let from = q.iter().position(|&c| c != 32).unwrap_or(q.len());
    let to = q.iter().rposition(|&c| c != 32).map_or(from, |k| k + 1);
    let q = &q[from..to];
    if q.is_empty() { return vec![] }
    let (t, map) = fold(text, o);
    let range = |a: usize, b: usize| (map[a], map[b - 1] + 1);
    let spots = |w: &[u16]| -> Vec<usize> {
        let mut out = vec![];
        if w.len() > t.len() { return out }
        for i in 0..=t.len() - w.len() {
            if out.len() >= 20_000 { break }
            if t[i] == w[0] && t[i..i + w.len()] == *w && (!o.word || (!letter(i.checked_sub(1).and_then(|k| t.get(k))) && !letter(t.get(i + w.len())))) { out.push(i) }
        }
        out
    };
    let words: Vec<&[u16]> = q.split(|&c| c == 32).collect();
    if !o.near || words.len() < 2 { return spots(q).into_iter().take(max).map(|i| vec![range(i, i + q.len())]).collect() }
    let mut n = 0;
    let mut nth: Vec<i64> = t.iter().map(|&c| { if c == 32 { n += 1 } n }).collect();
    nth.push(0);
    let lists: Vec<Vec<usize>> = words.iter().map(|w| spots(w)).collect();
    let (mut out, mut end) = (vec![], -1i64);
    'first: for &first in &lists[0] {
        if first as i64 <= end || out.len() >= max { continue }
        let mut used = vec![first];
        for l in &lists[1..] {
            let mut best: Option<usize> = None;
            for &p in l { if !used.contains(&p) && (nth[p] - nth[first]).abs() <= NEAR && best.is_none_or(|b| p.abs_diff(first) < b.abs_diff(first)) { best = Some(p) } }
            match best { Some(b) => used.push(b), None => continue 'first }
        }
        end = *used.iter().max().unwrap() as i64;
        let mut r: Vec<_> = used.iter().enumerate().map(|(i, &p)| range(p, p + words[i].len())).collect();
        r.sort_by_key(|r| r.0);
        out.push(r);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn find(t: &str, q: &str, o: FindOptions) -> Vec<Vec<(usize, usize)>> { find_all(&t.encode_utf16().collect::<Vec<_>>(), q, &o, 100) }
    #[test] fn turkish_letters_match_without_accents() { assert_eq!(find("Isı İLETİMİ ve ısı", "isi iletimi", FindOptions::default()), [[(0, 11)]]); assert_eq!(find("Çözelti çözelti", "cozelti", FindOptions::default()).len(), 2) }
    #[test] fn whole_words_only() { let o = FindOptions { word: true, ..Default::default() }; assert_eq!(find("kar karı kar", "kar", o), [[(0, 3)], [(9, 12)]]) }
    #[test] fn words_near_each_other() { let o = FindOptions { near: true, ..Default::default() }; assert_eq!(find("ısı ve kütle geçişi", "kütle ısı", o), [[(0, 3), (7, 12)]]) }
    #[test] fn broken_line_is_one_word() { assert_eq!(find("ile\u{2}\ntim", "iletim", FindOptions::default()), [[(0, 8)]]) }
}
