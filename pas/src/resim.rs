//! Taranmış sayfayı okumaya hazırlar: her nokta kendi zeminiyle kıyaslanır; koyu zemindeki açık yazı ve soluk yazı da beyaz üstüne siyah olur.
#[repr(C)]
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Kutu { pub x0: i32, pub y0: i32, pub x1: i32, pub y1: i32 }
#[derive(Clone, Copy, Debug, Default)]
pub struct Yer { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }
/// RGBA görüntü.
pub struct Resim { pub data: Vec<u8>, pub w: usize, pub h: usize }
/// `gray`: beyaz üstüne siyah sayfa. `back`: hücre hücre zemin rengi.
pub struct Kagit { pub gray: Vec<u8>, pub w: usize, pub h: usize, back: Vec<f32>, across: usize }
/// Sayfadaki düz çizgi: `at` yeri, `a` ile `b` iki ucu, `thick` kalınlığı (nokta).
#[derive(Clone, Copy, Debug)]
pub struct Cizgi { pub down: bool, pub at: f64, pub a: f64, pub b: f64, pub thick: f64, pub color: [u8; 3] }

const CELL: usize = 4;
/// Bu değerden koyu nokta mürekkeptir.
pub const INK: u8 = 150;
const FAINT: u8 = 170;
/// JS'in yuvarlaması: yarım yukarı gider.
pub fn round(x: f64) -> i32 { (x + 0.5).floor() as i32 }

pub fn paper(p: &Resim) -> Kagit {
    let (data, w, h) = (&p.data[..], p.w, p.h);
    let (cw, ch) = (w.div_ceil(CELL), h.div_ceil(CELL));
    let n = cw * ch;
    let mut low = vec![[0u8; 3]; n];
    for cy in 0..ch { for cx in 0..cw {
        let (mut s, mut k) = ([0u32; 3], 0u32);
        for y in cy * CELL..h.min((cy + 1) * CELL) { for q in data[(y * w + cx * CELL) * 4..(y * w + w.min((cx + 1) * CELL)) * 4].as_chunks::<4>().0 { for c in 0..3 { s[c] += q[c] as u32 } k += 1 } }
        low[cy * cw + cx] = s.map(|v| (v / k) as u8);
    } }
    // Komşusundan az ayrılan kareler aynı zemindir; gölge ve renk geçişi böylece zemin sayılır.
    let mut part = vec![0u32; n];
    let mut ground = vec![false; n];
    let mut list: Vec<u32> = Vec::with_capacity(n);
    let mut id = 0u32;
    for s in 0..n {
        if part[s] != 0 { continue }
        id += 1;
        let (mut l, mut r, mut t, mut b) = (cw, 0, ch, 0);
        list.clear(); list.push(s as u32); part[s] = id;
        let mut q = 0;
        while q < list.len() {
            let c = list[q] as usize; q += 1;
            let (x, y) = (c % cw, c / cw);
            l = l.min(x); r = r.max(x); t = t.min(y); b = b.max(y);
            let o = low[c];
            let mut go = |i: usize| { let p = low[i]; if part[i] == 0 && o[0].abs_diff(p[0]) <= 8 && o[1].abs_diff(p[1]) <= 8 && o[2].abs_diff(p[2]) <= 8 { part[i] = id; list.push(i as u32) } };
            if x > 0 { go(c - 1) }
            if x + 1 < cw { go(c + 1) }
            if y > 0 { go(c - cw) }
            if y + 1 < ch { go(c + cw) }
        }
        let size = list.len();
        // Küçük parça ancak dört kenarı dolu bir kutuysa zemindir; değilse iri bir harfin gövdesi olabilir.
        let mut ok = size > 6000;
        if !ok && size > 120 && r - l > 12 && b - t > 6 {
            let full = |len: usize, at: &dyn Fn(usize, usize) -> usize| (0..len).filter(|&i| part[at(i, 0)] == id || part[at(i, 1)] == id).count() as f64 > len as f64 * 0.8;
            ok = full(r - l + 1, &|i, k| (t + k) * cw + l + i) && full(r - l + 1, &|i, k| (b - k) * cw + l + i) && full(b - t + 1, &|i, k| (t + i) * cw + l + k) && full(b - t + 1, &|i, k| (t + i) * cw + r - k);
        }
        if ok { for &c in &list { ground[c as usize] = true } }
    }
    // Zemin rengi yakındaki aynı parçadan okunur; harflerin altına en yakın zeminden yayılır.
    let mut back = vec![0f32; n * 3];
    list.clear();
    for c in 0..n { if ground[c] {
        let (x, y) = (c % cw, c / cw);
        let (mut s, mut k) = ([0u32; 3], 0u32);
        let mut j = y.saturating_sub(6);
        while j <= (ch - 1).min(y + 6) { let mut i = x.saturating_sub(6); while i <= (cw - 1).min(x + 6) { let q = j * cw + i; if part[q] == part[c] { for z in 0..3 { s[z] += low[q][z] as u32 } k += 1 } i += 2 } j += 2 }
        for z in 0..3 { back[c * 3 + z] = (s[z] as f64 / k as f64) as f32 }
        list.push(c as u32);
    } }
    if list.is_empty() { back.fill(255.0) }
    let mut head = 0;
    while head < list.len() {
        let c = list[head] as usize; head += 1;
        let x = c % cw;
        let mut go = |i: usize| if !ground[i] { ground[i] = true; for k in 0..3 { back[i * 3 + k] = back[c * 3 + k] } list.push(i as u32) };
        if x > 0 { go(c - 1) }
        if x + 1 < cw { go(c + 1) }
        if c >= cw { go(c - cw) }
        if c + cw < n { go(c + cw) }
    }
    let mut gray = vec![0u8; w * h];
    for y in 0..h {
        let row = &back[y / CELL * cw * 3..];
        for (x, (g, q)) in gray[y * w..(y + 1) * w].iter_mut().zip(data[y * w * 4..].as_chunks::<4>().0).enumerate() {
            let b = &row[(x >> 2) * 3..(x >> 2) * 3 + 3];
            let d = (q[0] as f64 - b[0] as f64).abs().max((q[1] as f64 - b[1] as f64).abs()).max((q[2] as f64 - b[2] as f64).abs());
            *g = (255.0 - (d - 14.0) * 1.9) as u8;
        }
    }
    Kagit { gray, w, h, back, across: cw }
}

/// Tablo çizgileri ve alt çizgiler, harflere değip okumayı bozmasın diye okunan kopyalardan silinir. Silinen çizgiler geri verilir.
pub fn unline(p: &mut Kagit, pic: &mut Resim, dpi: f64) -> Vec<Cizgi> {
    let (w, h) = (p.w, p.h);
    let mut wipe = vec![false; w * h];
    let thick = 3.max(round(dpi * 0.03)) as usize;
    struct Bulgu { c: Cizgi, end: f64 }
    let mut found: Vec<Bulgu> = vec![];
    // Dikey arama için sayfa yan çevrilir; bellek düz okunsun.
    let mut side = vec![0u8; w * h];
    for by in (0..h).step_by(32) { for bx in (0..w).step_by(32) { for y in by..h.min(by + 32) { for x in bx..w.min(bx + 32) { side[x * h + y] = p.gray[y * w + x] } } } }
    let mut scan = |g: &[u8], n: usize, m: usize, down: bool, least: f64, hole: usize| {
        let o = |i: usize, j: usize| if down { i * w + j } else { j * w + i };
        for j in 0..m {
            let line = &g[j * n..(j + 1) * n];
            let (mut from, mut gap) = (0, 0);
            for i in 0..=n {
                if i < n && line[i] < FAINT { gap = 0; continue }
                if i < n && i > from { gap += 1; if gap <= hole { continue } }
                let end = i - gap;
                if end as f64 - from as f64 > least {
                    // Eşit aralık, eşit satırlı tabloda hep kesişme noktalarına denk gelir.
                    let mut t = [0usize; 11];
                    for f in 1..12 {
                        let q = from + ((end - from) as f64 * ((f as f64 * 0.618034) % 1.0)).floor() as usize;
                        let (mut a, mut b) = (j, j);
                        while a > 0 && j - a <= thick && g[(a - 1) * n + q] < FAINT { a -= 1 }
                        while b + 1 < m && b - j <= thick && g[(b + 1) * n + q] < FAINT { b += 1 }
                        t[f - 1] = b - a + 1;
                    }
                    t.sort();
                    if t[5] <= thick {
                        let (a, b, at) = (from as f64, end as f64, j as f64);
                        // Kalın ya da hafif eğik çizgi art arda birkaç sırada görünür; hepsi tek çizgidir.
                        if let Some(s) = found.iter_mut().rfind(|s| s.c.down == down && at - s.end <= 2.0 && a <= s.c.b + 6.0 && b >= s.c.a - 6.0) { s.c.a = s.c.a.min(a); s.c.b = s.c.b.max(b); s.end = at }
                        else { let q = o((from + end) >> 1, j) * 4; found.push(Bulgu { c: Cizgi { down, at, a, b, thick: t[5] as f64, color: [pic.data[q], pic.data[q + 1], pic.data[q + 2]] }, end: at }) }
                        for q in from..end { for b in j.saturating_sub(1)..=(m - 1).min(j + 1) { wipe[o(q, b)] = true } }
                    }
                }
                from = i + 1; gap = 0;
            }
        }
    };
    scan(&p.gray, w, h, false, dpi * 0.55, 2);
    // Soluk dikey çizgi yer yer kopar.
    scan(&side, h, w, true, dpi * 0.32, round(dpi * 0.02) as usize);
    for y in 0..h { for x in 0..w { let i = y * w + x; if wipe[i] {
        p.gray[i] = 255;
        let c = (y / CELL * p.across + (x >> 2)) * 3;
        for k in 0..3 { pic.data[i * 4 + k] = p.back[c + k] as u8 }
    } } }
    found.into_iter().map(|s| Cizgi { at: (s.c.at + s.end) / 2.0, ..s.c }).collect()
}

/// Birbirine değen mürekkep noktaları: harfler ve harf parçaları. Yazı olamayacak kadar küçük ve büyükler alınmaz.
pub fn blobs(p: &Kagit, dpi: f64) -> Vec<Kutu> {
    let (w, h, gray) = (p.w, p.h, &p.gray[..]);
    let mut out = vec![];
    let mut seen = vec![false; gray.len()];
    let mut list: Vec<u32> = vec![];
    let (least, most) = (dpi * 0.01, dpi * 0.7);
    for s in 0..gray.len() {
        if gray[s] >= INK || seen[s] { continue }
        list.clear(); list.push(s as u32); seen[s] = true;
        let mut b = Kutu { x0: w as i32, y0: h as i32, x1: 0, y1: 0 };
        let mut q = 0;
        while q < list.len() {
            let i = list[q] as usize; q += 1;
            let (x, y) = (i % w, i / w);
            b.x0 = b.x0.min(x as i32); b.x1 = b.x1.max(x as i32); b.y0 = b.y0.min(y as i32); b.y1 = b.y1.max(y as i32);
            for v in y.saturating_sub(1)..=(h - 1).min(y + 1) { for u in x.saturating_sub(1)..=(w - 1).min(x + 1) { let c = v * w + u; if gray[c] < INK && !seen[c] { seen[c] = true; list.push(c as u32) } } }
        }
        let (bw, bh) = ((b.x1 - b.x0) as f64, (b.y1 - b.y0) as f64);
        if list.len() >= 5 && bw.max(bh) >= least && bh < most && bw < most * 2.0 { out.push(b) }
    }
    out
}

/// İçindekiler sayfasında başlıkla sayfa numarası arasına dizilen noktalar yanındaki yazıyı okutmaz; okunan kopyadan silinir.
pub fn undot(p: &mut Kagit, marks: Vec<Kutu>, dpi: f64) -> Vec<Kutu> {
    let mut small: Vec<usize> = (0..marks.len()).filter(|&i| { let b = marks[i]; let (w, h) = ((b.x1 - b.x0 + 1) as f64, (b.y1 - b.y0 + 1) as f64); w.max(h) < dpi * 0.04 && w < h * 1.7 && h < w * 1.7 }).collect();
    small.sort_by_key(|&i| (marks[i].y1, marks[i].x0));
    let mut gone = vec![false; marks.len()];
    let mut any = false;
    let mut i = 0;
    while i < small.len() {
        let mut j = i + 1;
        while j < small.len() && marks[small[j]].y1 - marks[small[j - 1]].y1 <= 1 && (marks[small[j]].y1 - marks[small[i]].y1) as f64 <= dpi * 0.012 { j += 1 }
        let mut row = small[i..j].to_vec();
        row.sort_by_key(|&q| marks[q].x0);
        i = j;
        let mut run: Vec<usize> = vec![];
        let mut close = |run: &mut Vec<usize>| { if run.len() > 5 { any = true; for &b in run.iter() { gone[b] = true } } run.clear() };
        for b in row {
            let x = |q: usize| marks[q].x0 as f64;
            let gap = run.last().map_or(0.0, |&l| x(b) - x(l));
            let usual = if run.len() > 1 { x(run[1]) - x(run[0]) } else { gap };
            if !run.is_empty() && (gap > dpi * 0.11 || (gap - usual).abs() > (usual * 0.3).max(2.0)) { close(&mut run) }
            run.push(b);
        }
        close(&mut run);
    }
    if !any { return marks }
    for (b, _) in marks.iter().zip(&gone).filter(|x| *x.1) { for y in (b.y0 - 2).max(0) as usize..=(p.h - 1).min(b.y1 as usize + 2) { let r = y * p.w; p.gray[r + (b.x0 - 2).max(0) as usize..r + p.w.min(b.x1 as usize + 3)].fill(255) } }
    marks.into_iter().zip(gone).filter(|x| !x.1).map(|x| x.0).collect()
}

pub fn light(d: &[u8], o: usize) -> f64 { d[o] as f64 * 0.3 + d[o + 1] as f64 * 0.59 + d[o + 2] as f64 * 0.11 }
/// En büyük değerin ilk yeri.
pub fn peak(b: &[u32]) -> usize { let m = *b.iter().max().unwrap(); b.iter().position(|&v| v == m).unwrap() }

/// Görüntüdeki sözcüğün harflerini, çevresindeki zeminle örter. Sözcüğün dışına taşan çizgi ve imza parçalarına dokunulmaz.
pub fn erase(p: &mut Resim, k: f64, r: Yer) {
    let (pw, ph) = (p.w as f64, p.h as f64);
    let pad = 2.max(round(r.h * k * 0.18)) as f64;
    let (x0, y0, x1, y1) = (((r.x * k).floor() - pad).max(0.0), ((r.y * k).floor() - pad).max(0.0), (((r.x + r.w) * k).ceil() + pad).min(pw), (((r.y + r.h) * k).ceil() + pad).min(ph));
    if x1 - x0 < 3.0 || y1 - y0 < 3.0 { return }
    let (w, h, x0, y0) = ((x1 - x0) as usize, (y1 - y0) as usize, x0 as usize, y0 as usize);
    let spot = |i: usize| ((y0 + i / w) * p.w + x0 + i % w) * 4;
    let mut all = Vec::with_capacity(w * h);
    for y in 0..h { let o = ((y0 + y) * p.w + x0) * 4; for x in 0..w { all.push(light(&p.data, o + x * 4)) } }
    // Zemin: alandaki en yaygın parlaklık. Koyu zemine açık yazı da böylece bulunur.
    let mut bins = [0u32; 33];
    for &l in &all { bins[l as usize >> 3] += 1 }
    let top = (peak(&bins) * 8 + 4) as f64;
    let mut counts = [[0u32; 256]; 3];
    let mut near = 0;
    for (i, &l) in all.iter().enumerate() { if (l - top).abs() < 14.0 { near += 1; let o = spot(i); for c in 0..3 { counts[c][p.data[o + c] as usize] += 1 } } }
    let ground = counts.map(|n| { let mut s = 0; for v in 0..256 { s += n[v]; if s > near >> 1 { return v as u8 } } 255 });
    let mut mark: Vec<u8> = all.iter().map(|l| ((l - top).abs() > 26.0) as u8).collect();
    // Tablo çizgisi ve sözcüğü boydan boya geçen çizgiler yerinde kalır.
    let mut run = |n: usize, m: usize, si: usize, sj: usize, least: f64| for j in 0..m { let mut from = 0; for i in 0..=n { if i == n || mark[j * sj + i * si] == 0 { if (i - from) as f64 > least || i - from == n { for q in from..i { mark[j * sj + q * si] = 5 } } from = i + 1 } } };
    let high = r.h * k;
    // Eşittir ve tire de düz çizgidir; tablo çizgisi onlardan farklı olarak işaretin dışına taşar.
    let dash = r.h < 5.0 && r.w < 14.0 && r.h < 0.7 * r.w;
    run(w, h, 1, w, (high * 2.0).max(16.0).max(if dash { r.w * k + 3.0 } else { 0.0 }));
    run(h, w, w, 1, h as f64 * 0.94);
    let (fx, fy) = (x0 as f64, y0 as f64);
    let (ix0, iy0, ix1, iy1) = ((r.x * k).floor() - fx - 1.0, (r.y * k).floor() - fy - 1.0, ((r.x + r.w) * k).ceil() - fx + 1.0, ((r.y + r.h) * k).ceil() - fy + 1.0);
    let mut part: Vec<usize> = vec![];
    for s in 0..mark.len() {
        if mark[s] != 1 { continue }
        part.clear(); part.push(s); mark[s] = 2;
        let (mut inside, mut long, mut q) = (0usize, false, 0);
        while q < part.len() {
            let c = part[q]; q += 1;
            let (x, y) = (c % w, c / w);
            let (a, b) = (x as f64, y as f64);
            if a >= ix0 && a <= ix1 && b >= iy0 && b <= iy1 { inside += 1 }
            if x == 0 || y == 0 || x == w - 1 || y == h - 1 { long = true }
            let mut go = |i: usize| if mark[i] == 1 { mark[i] = 2; part.push(i) };
            if x + 1 < w { go(c + 1) }
            if x > 0 { go(c - 1) }
            if y + 1 < h { go(c + w) }
            if y > 0 { go(c - w) }
        }
        let (n, inside) = (part.len() as f64, inside as f64);
        let keep = (long && inside < n * 0.6) || inside < n * 0.35;
        for &i in &part { mark[i] = if keep { 4 } else { 3 } }
    }
    let soft = 1.max(round(k * 0.45)) as usize;
    // Silinecek noktalar, çevrelerine birer adım yayılır.
    let mut hit = vec![false; w * h];
    for y in 0..h { for x in 0..w { if mark[y * w + x] == 3 { for b in y.saturating_sub(soft)..=(h - 1).min(y + soft) { hit[b * w + x.saturating_sub(soft)..=b * w + (w - 1).min(x + soft)].fill(true) } } } }
    for i in 0..w * h { if hit[i] && mark[i] < 4 { let o = spot(i); p.data[o..o + 3].copy_from_slice(&ground) } }
}

// --- JPEG: temel sıkıştırma, renkler eksiltilmeden. Çizelgeler standardın ekindekilerdir (ITU T.81, Ek K).
const ZIGZAG: [usize; 64] = [0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11, 18, 24, 31, 40, 44, 53, 10, 19, 23, 32, 39, 45, 52, 54, 20, 22, 33, 38, 46, 51, 55, 60, 21, 34, 37, 47, 50, 56, 59, 61, 35, 36, 48, 49, 57, 58, 62, 63];
const QY: [u32; 64] = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC: [u32; 64] = { let mut q = [99; 64]; q[0] = 17; q[1] = 18; q[2] = 24; q[3] = 47; q[8] = 18; q[9] = 21; q[10] = 26; q[11] = 66; q[16] = 24; q[17] = 26; q[18] = 56; q[24] = 47; q[25] = 66; q };
const DC: [[u8; 16]; 2] = [[0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]];
const AC: [[u8; 16]; 2] = [[0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77]];
const ACV: [[u8; 162]; 2] = [
    [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa],
    [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa]];
fn codes(n: &[u8; 16], v: &[u8]) -> [(u32, u32); 256] { let mut t = [(0, 0); 256]; let (mut c, mut p) = (0, 0); for k in 0..16 { for _ in 0..n[k] { t[v[p] as usize] = (c, k as u32 + 1); p += 1; c += 1 } c *= 2 } t }
struct Bits { out: Vec<u8>, acc: u64, n: u32 }
impl Bits {
    fn put(&mut self, (v, n): (u32, u32)) { self.acc = self.acc << n | v as u64; self.n += n; while self.n >= 8 { self.n -= 8; let b = (self.acc >> self.n) as u8; self.out.push(b); if b == 255 { self.out.push(0) } } }
    fn number(&mut self, v: i32, size: u32) { self.put((if v < 0 { v + (1 << size) - 1 } else { v } as u32, size)) }
}
/// Sekiz sütunun (ya da satırın) birlikte dönüşümü.
#[inline(always)]
fn dct(d: [[f64; 8]; 8]) -> [[f64; 8]; 8] {
    let mut o = [[0.0; 8]; 8];
    for i in 0..8 {
        let (t0, t7, t1, t6) = (d[0][i] + d[7][i], d[0][i] - d[7][i], d[1][i] + d[6][i], d[1][i] - d[6][i]);
        let (t2, t5, t3, t4) = (d[2][i] + d[5][i], d[2][i] - d[5][i], d[3][i] + d[4][i], d[3][i] - d[4][i]);
        let (a, b, c, e) = (t0 + t3, t0 - t3, t1 + t2, t1 - t2);
        o[0][i] = a + c; o[4][i] = a - c;
        let z1 = (e + b) * 0.707106781;
        o[2][i] = b + z1; o[6][i] = b - z1;
        let (a, c, e) = (t4 + t5, t5 + t6, t6 + t7);
        let z5 = (a - e) * 0.382683433;
        let (z2, z4, z3) = (0.541196100 * a + z5, 1.306562965 * e + z5, c * 0.707106781);
        let (y, x) = (t7 + z3, t7 - z3);
        o[5][i] = x + z2; o[3][i] = x - z2; o[1][i] = y + z4; o[7][i] = y - z4;
    }
    o
}
#[inline(always)]
fn turn(d: [[f64; 8]; 8]) -> [[f64; 8]; 8] { let mut o = [[0.0; 8]; 8]; for i in 0..8 { for j in 0..8 { o[i][j] = d[j][i] } } o }
pub fn jpeg(p: &Resim, quality: u32) -> Vec<u8> {
    #[cfg(target_arch = "x86_64")]
    if is_x86_feature_detected!("avx2") { return unsafe { jpeg_avx2(p, quality) } }
    encode(p, quality)
}
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn jpeg_avx2(p: &Resim, quality: u32) -> Vec<u8> { encode(p, quality) }
#[inline(always)]
fn encode(p: &Resim, quality: u32) -> Vec<u8> {
    let (w, h) = (p.w, p.h);
    let sf = if quality < 50 { 5000 / quality } else { 200 - quality * 2 };
    let table = |q: &[u32; 64]| { let mut t = [0u8; 64]; for i in 0..64 { t[ZIGZAG[i]] = ((q[i] * sf + 50) / 100).clamp(1, 255) as u8 } t };
    let q = [table(&QY), table(&QC)];
    const S: [f64; 8] = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.541196100, 0.275899379];
    let fd = q.map(|q| { let mut f = [[0.0; 8]; 8]; for i in 0..64 { f[i / 8][i % 8] = 1.0 / (q[ZIGZAG[i]] as f64 * S[i / 8] * S[i % 8] * 8.0) } f });
    let dcv: [u8; 12] = std::array::from_fn(|i| i as u8);
    let (hd, ha) = ([codes(&DC[0], &dcv), codes(&DC[1], &dcv)], [codes(&AC[0], &ACV[0]), codes(&AC[1], &ACV[1])]);
    let mut b = Bits { out: Vec::with_capacity(w * h / 4), acc: 0, n: 0 };
    b.out.extend([0xff, 0xd8, 0xff, 0xe0, 0, 16, b'J', b'F', b'I', b'F', 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xdb, 0, 132, 0]);
    b.out.extend(q[0]); b.out.push(1); b.out.extend(q[1]);
    b.out.extend([0xff, 0xc0, 0, 17, 8, (h >> 8) as u8, h as u8, (w >> 8) as u8, w as u8, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xc4, 1, 0xa2]);
    for k in 0..2 { b.out.push(k as u8); b.out.extend(DC[k]); b.out.extend(dcv); b.out.push(0x10 + k as u8); b.out.extend(AC[k]); b.out.extend(ACV[k]) }
    b.out.extend([0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
    let mut last = [0i32; 3];
    for y in (0..h).step_by(8) { for x in (0..w).step_by(8) {
        let mut d = [[[0f64; 8]; 8]; 3];
        for j in 0..8 { let r = (y + j).min(h - 1) * w; for i in 0..8 {
            let o = (r + (x + i).min(w - 1)) * 4;
            let [r, g, b] = [p.data[o] as i32, p.data[o + 1] as i32, p.data[o + 2] as i32];
            d[0][j][i] = (((19595 * r + 38470 * g + 7471 * b + 0x8000) >> 16) - 128) as f64;
            d[1][j][i] = (((-11059 * r - 21709 * g + 32768 * b + 0x807fff) >> 16) - 128) as f64;
            d[2][j][i] = (((32768 * r + 0x807fff - 27439 * g - 5329 * b) >> 16) - 128) as f64;
        } }
        for c in 0..3 {
            let k = c.min(1);
            let t = dct(turn(dct(turn(d[c]))));
            let mut u = [0i32; 64];
            for j in 0..8 { let mut v = [0i32; 8]; for i in 0..8 { let f = t[j][i] * fd[k][j][i]; v[i] = (if f > 0.0 { f + 0.5 } else { f - 0.5 }) as i32 } for i in 0..8 { u[ZIGZAG[j * 8 + i]] = v[i] } }
            let size = |v: i32| 32 - v.unsigned_abs().leading_zeros();
            let diff = u[0] - last[c]; last[c] = u[0];
            b.put(hd[k][size(diff) as usize]);
            if diff != 0 { b.number(diff, size(diff)) }
            let end = (1..64).rev().find(|&i| u[i] != 0).unwrap_or(0);
            let mut zeros = 0;
            for i in 1..=end {
                if u[i] == 0 { zeros += 1; continue }
                while zeros > 15 { b.put(ha[k][0xf0]); zeros -= 16 }
                let s = size(u[i]);
                b.put(ha[k][zeros << 4 | s as usize]); b.number(u[i], s); zeros = 0;
            }
            if end != 63 { b.put(ha[k][0]) }
        }
    } }
    let left = (8 - b.n % 8) % 8;
    // Son bayt birlerle dolar.
    if left > 0 { b.put(((1 << left) - 1, left)) }
    b.out.extend([0xff, 0xd9]);
    b.out
}
