//! Tesseract'ın yazı tanıma ağı: [C3x3 tanh16] [en büyük 3x3] [dikey LSTM] [LSTM] [ters LSTM] [LSTM] [softmax].
//! Ağırlıklar bütün iş parçacıklarında ortaktır. Sonuç, Tesseract'ın kendi hesabıyla aynı sayılardır.
use std::arch::x86_64::*;

/// Tesseract'ın bir ağırlık tablosu; son sütun sabittir.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Tablo { w: *const i8, scale: *const f32, out: i32, inp: i32 }

#[repr(C, align(32))]
#[derive(Clone, Copy)]
struct B32([i8; 32]);

/// Yazmaçlara göre dizilmiş ağırlıklar: dörtlü girdi öbekleri, sekizer çıktı.
struct Mat { w: Vec<B32>, add: Vec<i32>, sign_add: Vec<i32>, scale: Vec<f32>, groups: usize, regs: usize }
fn panels(regs: usize) -> impl Iterator<Item = (usize, usize)> {
    let mut at = 0;
    std::iter::from_fn(move || { let left = regs - at; if left == 0 { return None } let r = [12, 8, 4, 2, 1].into_iter().find(|&r| r <= left).unwrap(); at += r; Some((at - r, r)) })
}
impl Mat {
    unsafe fn new(t: &[Tablo]) -> Mat { unsafe {
        let inp = t[0].inp as usize - 1;
        let groups = inp.div_ceil(4);
        let regs: usize = t.iter().map(|t| (t.out as usize).div_ceil(8)).sum();
        // Her çıktının kaynağı: hangi tablo, hangi satır.
        let mut rows: Vec<Option<(usize, usize)>> = Vec::new();
        for (k, t) in t.iter().enumerate() { for o in 0..(t.out as usize).next_multiple_of(8) { rows.push((o < t.out as usize).then_some((k, o))) } }
        let at = |o: usize, i: usize| -> i8 { match rows[o] { Some((k, r)) if i < inp => *t[k].w.add(r * t[k].inp as usize + i), _ => 0 } };
        let mut w = Vec::with_capacity(regs * groups);
        for (from, r) in panels(regs) { for g in 0..groups { for q in 0..r { let mut b = B32([0; 32]); for o in 0..8 { for i in 0..4 { b.0[o * 4 + i] = at((from + q) * 8 + o, g * 4 + i) } } w.push(b) } } }
        let (mut add, mut sign_add, mut scale) = (vec![], vec![], vec![]);
        for (o, row) in rows.iter().enumerate() {
            let (bias, s) = row.map_or((0, 0.0), |(k, r)| (*t[k].w.add(r * t[k].inp as usize + inp) as i32 * 127, *t[k].scale.add(r)));
            sign_add.push(bias); add.push(bias - 128 * (0..inp).map(|i| at(o, i) as i32).sum::<i32>()); scale.push(s);
        }
        Mat { w, add, sign_add, scale, groups, regs }
    } }
}

#[target_feature(enable = "avx2,avxvnni")]
unsafe fn panel_vnni<const R: usize>(w: *const __m256i, u: *const i32, groups: usize) -> [__m256i; R] { unsafe {
    let mut s = [_mm256_setzero_si256(); R];
    for g in 0..groups { let x = _mm256_set1_epi32(*u.add(g)); for r in 0..R { s[r] = _mm256_dpbusd_avx_epi32(s[r], x, _mm256_load_si256(w.add(g * R + r))) } }
    s
} }
#[target_feature(enable = "avx2")]
unsafe fn panel_avx2<const R: usize>(w: *const __m256i, u: *const i32, groups: usize) -> [__m256i; R] { unsafe {
    let mut s = [_mm256_setzero_si256(); R];
    let one = _mm256_set1_epi16(1);
    for g in 0..groups { let x = _mm256_set1_epi32(*u.add(g)); let a = _mm256_abs_epi8(x); for r in 0..R { s[r] = _mm256_add_epi32(s[r], _mm256_madd_epi16(_mm256_maddubs_epi16(a, _mm256_sign_epi8(_mm256_load_si256(w.add(g * R + r)), x)), one)) } }
    s
} }
/// `u`: VNNI'de 128 eklenmiş, değilse işaretli girdiler.
#[target_feature(enable = "avx2,avxvnni")]
unsafe fn dot_vnni(m: &Mat, u: *const i32, out: *mut f32) { unsafe {
    macro_rules! go { ($from:expr, $r:literal) => {{ let s = panel_vnni::<$r>(m.w.as_ptr().add($from * m.groups) as _, u, m.groups); finish(m, &m.add, $from, &s, out) }} }
    for (from, r) in panels(m.regs) { match r { 12 => go!(from, 12), 8 => go!(from, 8), 4 => go!(from, 4), 2 => go!(from, 2), _ => go!(from, 1) } }
} }
#[target_feature(enable = "avx2")]
unsafe fn dot_avx2(m: &Mat, u: *const i32, out: *mut f32) { unsafe {
    macro_rules! go { ($from:expr, $r:literal) => {{ let s = panel_avx2::<$r>(m.w.as_ptr().add($from * m.groups) as _, u, m.groups); finish(m, &m.sign_add, $from, &s, out) }} }
    for (from, r) in panels(m.regs) { match r { 12 => go!(from, 12), 8 => go!(from, 8), 4 => go!(from, 4), 2 => go!(from, 2), _ => go!(from, 1) } }
} }
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn finish(m: &Mat, add: &[i32], from: usize, s: &[__m256i], out: *mut f32) { unsafe {
    for (r, &v) in s.iter().enumerate() {
        let o = (from + r) * 8;
        let v = _mm256_add_epi32(v, _mm256_loadu_si256(add.as_ptr().add(o) as _));
        _mm256_storeu_ps(out.add(o), _mm256_mul_ps(_mm256_cvtepi32_ps(v), _mm256_loadu_ps(m.scale.as_ptr().add(o))));
    }
} }

/// Çizelgedeki değer ve bir sonrakine fark.
struct Curve { v: Vec<f32>, d: Vec<f32> }
const SIZE: usize = 4096;
impl Curve { unsafe fn new(t: *const f32) -> Curve { let t = unsafe { std::slice::from_raw_parts(t, SIZE) }; Curve { v: t.to_vec(), d: (0..SIZE).map(|i| if i + 1 < SIZE { t[i + 1] - t[i] } else { 0.0 }).collect() } } }
/// Mutlak değerin eğri karşılığı ve işareti.
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn curve(c: &Curve, x: __m256) -> (__m256, __m256) { unsafe {
    let sign = _mm256_set1_ps(-0.0);
    let a = _mm256_mul_ps(_mm256_andnot_ps(sign, x), _mm256_set1_ps(256.0));
    let big = _mm256_cmp_ps::<_CMP_GE_OQ>(a, _mm256_set1_ps((SIZE - 1) as f32));
    let i = _mm256_cvttps_epi32(_mm256_min_ps(a, _mm256_set1_ps((SIZE - 1) as f32)));
    let y = _mm256_add_ps(_mm256_i32gather_ps::<4>(c.v.as_ptr(), i), _mm256_mul_ps(_mm256_i32gather_ps::<4>(c.d.as_ptr(), i), _mm256_sub_ps(a, _mm256_cvtepi32_ps(i))));
    (_mm256_blendv_ps(y, _mm256_set1_ps(1.0), big), _mm256_cmp_ps::<_CMP_LT_OQ>(x, _mm256_setzero_ps()))
} }
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn tanh(c: &Curve, x: __m256) -> __m256 { unsafe { let (y, neg) = curve(c, x); _mm256_xor_ps(y, _mm256_and_ps(neg, _mm256_set1_ps(-0.0))) } }
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn logistic(c: &Curve, x: __m256) -> __m256 { unsafe { let (y, neg) = curve(c, x); _mm256_blendv_ps(y, _mm256_sub_ps(_mm256_set1_ps(1.0), y), neg) } }
/// -1..1 arası sekiz değer, 127'ye göre yuvarlanmış bayt.
#[inline]
#[target_feature(enable = "avx2")]
unsafe fn small(x: __m256) -> i64 { #[allow(unused_unsafe)] unsafe {
    let sign = _mm256_set1_ps(-0.0);
    let x = _mm256_mul_ps(x, _mm256_set1_ps(127.0));
    let r = _mm256_cvttps_epi32(_mm256_or_ps(_mm256_add_ps(_mm256_andnot_ps(sign, x), _mm256_set1_ps(0.5)), _mm256_and_ps(sign, x)));
    let r = _mm256_max_epi32(_mm256_min_epi32(r, _mm256_set1_epi32(127)), _mm256_set1_epi32(-127));
    let p = _mm_packs_epi32(_mm256_castsi256_si128(r), _mm256_extracti128_si256::<1>(r));
    _mm_cvtsi128_si64(_mm_packs_epi16(p, p))
} }

struct Lstm { m: Mat, ni: usize, ns: usize }
struct State { u: Vec<i32>, g: Vec<f32>, s: Vec<f32> }
pub struct Ag { conv: Mat, l: [Lstm; 4], soft: Mat, no: usize, tanh: Curve, logistic: Curve, vnni: bool }
unsafe impl Sync for Ag {}
unsafe impl Send for Ag {}

impl Lstm {
    fn state(&self) -> State { State { u: vec![0; self.m.groups + 8], g: vec![0.0; self.ns * 4], s: vec![0.0; self.ns] } }
    /// Bir adım: girdi ve önceki çıktı `st.u` içindedir; yeni çıktı onun yerine yazılır.
    #[target_feature(enable = "avx2")]
    unsafe fn step(&self, a: &Ag, st: &mut State) { unsafe {
        let n = self.ns;
        a.dot(&self.m, st.u.as_ptr(), st.g.as_mut_ptr());
        let (g, s) = (st.g.as_ptr(), st.s.as_mut_ptr());
        let to = (st.u.as_mut_ptr() as *mut u8).add(self.ni);
        let flip = if a.vnni { 0x8080808080808080u64 as i64 } else { 0 };
        for i in (0..n).step_by(8) {
            let ci = tanh(&a.tanh, _mm256_loadu_ps(g.add(i)));
            let gi = logistic(&a.logistic, _mm256_loadu_ps(g.add(n + i)));
            let gf = logistic(&a.logistic, _mm256_loadu_ps(g.add(2 * n + i)));
            let go = logistic(&a.logistic, _mm256_loadu_ps(g.add(3 * n + i)));
            let v = _mm256_add_ps(_mm256_mul_ps(_mm256_loadu_ps(s.add(i)), gf), _mm256_mul_ps(ci, gi));
            let v = _mm256_max_ps(_mm256_min_ps(v, _mm256_set1_ps(100.0)), _mm256_set1_ps(-100.0));
            _mm256_storeu_ps(s.add(i), v);
            (to.add(i) as *mut i64).write_unaligned(small(_mm256_mul_ps(tanh(&a.tanh, v), go)) ^ flip);
        }
    } }
    fn zero(&self, a: &Ag, st: &mut State) {
        st.s.fill(0.0);
        unsafe { std::ptr::write_bytes((st.u.as_mut_ptr() as *mut u8).add(self.ni), a.zero(), self.ns) }
    }
    /// Satır boyunca yürür. Girdi ve çıktı baytları VNNI için kaydırılmış haldedir.
    #[target_feature(enable = "avx2")]
    unsafe fn row(&self, a: &Ag, x: &[u8], w: usize, back: bool) -> Vec<u8> { unsafe {
        let mut st = self.state();
        self.zero(a, &mut st);
        let mut out = vec![0u8; w * self.ns];
        for k in 0..w {
            let t = if back { w - 1 - k } else { k };
            let u = st.u.as_mut_ptr() as *mut u8;
            std::ptr::copy_nonoverlapping(x.as_ptr().add(t * self.ni), u, self.ni);
            self.step(a, &mut st);
            std::ptr::copy_nonoverlapping((st.u.as_ptr() as *const u8).add(self.ni), out.as_mut_ptr().add(t * self.ns), self.ns);
        }
        out
    } }
}

struct Rand(u64);
impl Rand { fn byte(&mut self) -> i8 { self.0 = self.0 * 48271 % 2147483647; let x = 127.0 * 2.0 * self.0 as f64 / 2147483647.0 - 127.0; if x >= 0.0 { (x + 0.5) as i32 as i8 } else { (-((-x + 0.5) as i32)) as i8 } } }

#[inline]
#[target_feature(enable = "avx2")]
unsafe fn exp(x: __m256) -> __m256 { #[allow(unused_unsafe)] unsafe {
    let k = _mm256_round_ps::<{ _MM_FROUND_TO_NEAREST_INT | _MM_FROUND_NO_EXC }>(_mm256_mul_ps(x, _mm256_set1_ps(std::f32::consts::LOG2_E)));
    let r = _mm256_sub_ps(_mm256_sub_ps(x, _mm256_mul_ps(k, _mm256_set1_ps(0.693_359_4))), _mm256_mul_ps(k, _mm256_set1_ps(-2.121_944_4e-4)));
    let mut p = _mm256_set1_ps(1.987_569_1e-4);
    for c in [1.398_199_9e-3, 8.333_452e-3, 4.166_579_6e-2, 1.666_666_5e-1, 0.5, 1.0, 1.0] { p = _mm256_add_ps(_mm256_mul_ps(p, r), _mm256_set1_ps(c)) }
    _mm256_mul_ps(p, _mm256_castsi256_ps(_mm256_slli_epi32::<23>(_mm256_add_epi32(_mm256_cvtps_epi32(k), _mm256_set1_epi32(127)))))
} }

impl Ag {
    fn zero(&self) -> u8 { if self.vnni { 128 } else { 0 } }
    #[inline]
    unsafe fn dot(&self, m: &Mat, u: *const i32, out: *mut f32) { unsafe { if self.vnni { dot_vnni(m, u, out) } else { dot_avx2(m, u, out) } } }

    #[target_feature(enable = "avx2")]
    unsafe fn run(&self, x: &[i8], h: usize, w: usize, seed: u32, out: &mut [f32]) { unsafe {
        let mut rand = Rand(seed as u64);
        let flip = self.zero();
        // 3x3 pencere; kenarın dışı, Tesseract'ın sırasıyla aynı rastgele sayılarla dolar.
        let mut a = vec![0u8; w * h * 16];
        let mut g = [0f32; 16];
        for y in 0..h { for x0 in 0..w {
            let mut u = [[0i8; 4]; 3];
            let f = u.as_flattened_mut();
            let t = y * w + x0;
            if y > 0 && y + 1 < h && x0 > 0 && x0 + 1 < w {
                for d in 0..3 { let c = t + d - 1; f[d * 3] = *x.get_unchecked(c - w); f[d * 3 + 1] = *x.get_unchecked(c); f[d * 3 + 2] = *x.get_unchecked(c + w) }
            } else { for d in 0..3 {
                let out = (d == 0 && x0 == 0) || (d == 2 && x0 + 1 == w);
                for e in 0..3 { f[d * 3 + e] = if out || (e == 0 && y == 0) || (e == 2 && y + 1 == h) { rand.byte() } else { x[(y + e - 1) * w + x0 + d - 1] } }
            } }
            let mut v = [0i32; 3];
            for k in 0..3 { v[k] = i32::from_le_bytes(u[k].map(|b| b as u8 ^ flip)) }
            self.dot(&self.conv, v.as_ptr(), g.as_mut_ptr());
            for k in 0..2 { (a.as_mut_ptr().add(t * 16 + k * 8) as *mut i64).write_unaligned(small(tanh(&self.tanh, _mm256_loadu_ps(g.as_ptr().add(k * 8))))) }
        } }
        let (h3, w3) = (h / 3, w / 3);
        // Her sütun kendi başına, yukarıdan aşağı okunur; son çıktısı sütunun özetidir.
        let l = &self.l[0];
        let mut st = l.state();
        let mut sum = vec![0u8; w3 * l.ns];
        let xor = _mm_set1_epi8(flip as i8);
        for x0 in 0..w3 {
            l.zero(self, &mut st);
            for y in 0..h3 {
                let mut m = _mm_set1_epi8(-128);
                for dy in 0..3 { for dx in 0..3 { m = _mm_max_epi8(m, _mm_loadu_si128(a.as_ptr().add(((y * 3 + dy) * w + x0 * 3 + dx) * 16) as _)) } }
                _mm_storeu_si128(st.u.as_mut_ptr() as _, _mm_xor_si128(m, xor));
                l.step(self, &mut st);
            }
            std::ptr::copy_nonoverlapping((st.u.as_ptr() as *const u8).add(l.ni), sum.as_mut_ptr().add(x0 * l.ns), l.ns);
        }
        let v = self.l[1].row(self, &sum, w3, false);
        let v = self.l[2].row(self, &v, w3, true);
        let v = self.l[3].row(self, &v, w3, false);
        let ns = self.l[3].ns;
        let mut u = vec![0i32; self.soft.groups + 8];
        let mut g = vec![0f32; self.soft.regs * 8];
        for t in 0..w3 {
            std::ptr::copy_nonoverlapping(v.as_ptr().add(t * ns), u.as_mut_ptr() as *mut u8, ns);
            self.dot(&self.soft, u.as_ptr(), g.as_mut_ptr());
            let o = &mut out[t * self.no..(t + 1) * self.no];
            let top = g[..self.no].iter().fold(f32::NEG_INFINITY, |a, &b| a.max(b));
            for i in (0..g.len()).step_by(8) { let p = g.as_mut_ptr().add(i); _mm256_storeu_ps(p, exp(_mm256_min_ps(_mm256_setzero_ps(), _mm256_max_ps(_mm256_set1_ps(-86.0), _mm256_sub_ps(_mm256_loadu_ps(p), _mm256_set1_ps(top)))))) }
            let mut total = 0.0;
            for &p in &g[..self.no] { total += p }
            for (o, &p) in o.iter_mut().zip(&g) { *o = p / total }
        }
    } }
}

/// `t`: 18 tablo (evrişim, dört LSTM'in CI GI GF1 GO kapıları, çıkış). İşlemci uygun değilse boş döner; o zaman Tesseract kendi hesabını yapar.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ag_yap(t: *const Tablo, tanh: *const f32, logistic: *const f32, vnni: bool) -> *const Ag { unsafe {
    if !is_x86_feature_detected!("avx2") { return std::ptr::null() }
    let t = std::slice::from_raw_parts(t, 18);
    let l = |k: usize| { let q = &t[1 + k * 4..5 + k * 4]; Lstm { m: Mat::new(q), ni: (q[0].inp - 1 - q[0].out) as usize, ns: q[0].out as usize } };
    let a = Ag { conv: Mat::new(&t[..1]), l: [l(0), l(1), l(2), l(3)], soft: Mat::new(&t[17..]), no: t[17].out as usize, tanh: Curve::new(tanh), logistic: Curve::new(logistic), vnni: vnni && is_x86_feature_detected!("avxvnni") };
    if a.l.iter().any(|l| l.ns % 8 != 0 || l.ni % 8 != 0) || t[0].out != 16 || t[0].inp != 10 { return std::ptr::null() }
    Box::into_raw(Box::new(a))
} }
/// `x`: `h`×`w` girdi. `out`: `w/3` × sınıf sayısı olasılık.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ag_calis(a: *const Ag, x: *const i8, h: i32, w: i32, seed: u32, out: *mut f32) { unsafe {
    let (a, h, w) = (&*a, h as usize, w as usize);
    a.run(std::slice::from_raw_parts(x, h * w), h, w, seed, std::slice::from_raw_parts_mut(out, w / 3 * a.no))
} }
