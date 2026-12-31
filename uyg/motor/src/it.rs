//! Bir kutu uzayınca altındakilerin ne kadar aşağı ineceğini hesaplar. Bütün ölçüler ekrandaki sayfaya göredir.
use crate::belge::Rect;

#[derive(Clone, Copy)]
pub struct Thing { pub rect: Rect, /// Çizgi ya da dolgu; yazı ve resim değil.
    pub path: bool }
/// `moves`: aşağı kayan (sıra, ne kadar). `grows`: üstü yerinde kalıp altı uzayan çerçeve ya da dikey çizgi. `over`: sayfaya sığmadı.
pub struct Push { pub moves: Vec<(usize, f64)>, pub grows: Vec<(usize, f64)>, pub over: bool }
struct Band { top: f64, bottom: f64, list: Vec<usize>, down: f64 }
fn overlaps(r: Rect, from: f64, to: f64, slack: f64) -> bool { r.x < to + slack && r.x + r.w > from - slack }
/// `old`: kutunun önceki yeri, `from`/`to`: yazının yeni sol ve sağ sınırı, `base`: önceki son satırın taban çizgisi, `by`: ne kadar uzadığı, `line`: satır aralığı.
pub fn push_down(things: &[Thing], w: f64, h: f64, old: Rect, from: f64, to: f64, base: f64, by: f64, line: f64) -> Push {
    let bottom = old.y + old.h;
    let all: Vec<usize> = (0..things.len()).filter(|&i| { let r = things[i].rect; !(r.h > 0.8 * h && r.w > 0.8 * w) }).collect();
    let at = |i: usize| things[i].rect;
    let mut below: Vec<usize> = all.iter().copied().filter(|&i| at(i).y > base).collect();
    below.sort_by(|&a, &b| at(a).y.total_cmp(&at(b).y));
    // Kutunun yanında başka yazı ya da resim varsa sayfa sütunlu ya da tabloludur; yalnızca kutunun altına denk gelenler iner.
    let beside = all.iter().any(|&i| { let r = at(i); !things[i].path && r.y < bottom - 0.3 * line && r.y + r.h > old.y + 0.3 * line && (r.x >= old.x + old.w - 1.0 || r.x + r.w <= old.x + 1.0) });
    let (mut left, mut right) = (from.min(old.x), to.max(old.x + old.w));
    let mut moving = below.clone();
    if beside {
        moving.clear();
        let mut i = 0;
        while i < below.len() {
            let j = i + below[i..].iter().position(|&t| at(t).y - at(below[i]).y >= 3.0).unwrap_or(below.len() - i);
            let mut rest = below[i..j].to_vec();
            loop {
                let (hit, other): (Vec<usize>, Vec<usize>) = rest.iter().partition(|&&t| overlaps(at(t), left, right, if things[t].path { 2.0 } else { 0.0 }));
                if hit.is_empty() { break }
                rest = other;
                for t in hit { let r = at(t); left = left.min(r.x); right = right.max(r.x + r.w); moving.push(t) }
            }
            i = j;
        }
    }
    let mut bands: Vec<Band> = vec![];
    for t in moving {
        let r = at(t);
        match bands.last_mut() { Some(b) if r.y < b.bottom => { b.list.push(t); b.bottom = b.bottom.max(r.y + r.h) } _ => bands.push(Band { top: r.y, bottom: r.y + r.h, list: vec![t], down: 0.0 }) }
    }
    // Sayfa numarası ve altbilgi yerinde kalır.
    let mut limit = h - 24.0;
    while let Some(b) = bands.last() {
        let above = if bands.len() > 1 { bands[bands.len() - 2].bottom } else { bottom };
        if b.top < 0.9 * h || b.top - above < 1.2 * line { break }
        limit = b.top - 2.0;
        bands.pop();
    }
    let mut over = true;
    // Aradaki boşluklar korunur; yalnızca büyük boşluklar, sayfaya sığmıyorsa küçükler de kaymayı emer.
    for keep in [2.5, 1.3, 0.6, 0.2] {
        let (mut down, mut end) = (by, bottom);
        for b in &mut bands { down = (down - (b.top - end - keep * line).max(0.0)).max(0.0); b.down = down; end = b.bottom }
        over = bottom + by > limit + 4.0 || bands.iter().any(|b| b.down > 0.0 && b.bottom + b.down > limit);
        if !over { break }
    }
    let moves = bands.iter().filter(|b| b.down > 0.01).flat_map(|b| b.list.iter().map(|&t| (t, b.down))).collect();
    let grows = all.iter().filter(|&&i| { let r = at(i); things[i].path && r.y <= base && r.y + r.h > base + 0.1 * line && r.h > 0.5 * line && overlaps(r, left, right, 12.0) })
        .map(|&i| { let r = at(i); (i, bands.iter().rfind(|b| b.top < r.y + r.h + 3.0).map_or((bottom + by - r.y - r.h + 2.0).max(0.0), |b| b.down)) }).filter(|g| g.1 > 0.01).collect();
    Push { moves, grows, over }
}
