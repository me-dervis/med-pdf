//! Sayfada çizilmiş yatay ve dikey çizgiler. Tablo hücreleri bunlara göre ayrılır. Ölçüler ekrandaki sayfaya göredir.
use crate::belge::{Belge, Rect};
use crate::pdfium::H;
use crate::sekil::Point;
use std::ffi::c_int;

/// `at`: çizginin yeri; `a` ile `b` iki ucu.
#[derive(Clone, Copy, Debug)]
pub struct Bar { pub a: f64, pub b: f64, pub at: f64, /// Dikey bir çizgiyle birleşiyor: tablonun parçası.
    pub grid: bool, /// Kesiştiği öteki çizgilerle ortak kümesi.
    pub net: usize }
#[derive(Default)]
pub struct Rules { pub across: Vec<Bar>, pub walls: Vec<Bar> }
fn bar(a: f64, b: f64, at: f64) -> Bar { Bar { a, b, at, grid: false, net: 0 } }
const THIN: f64 = 3.0;
/// Uç uca gelen parçalar tek çizgi olur; Word her hücrenin kenarını ayrı bir dikdörtgen olarak yazar.
fn fuse(mut l: Vec<Bar>) -> Vec<Bar> {
    let mut out: Vec<Bar> = vec![];
    l.sort_by(|p, q| p.at.total_cmp(&q.at));
    let mut i = 0;
    while i < l.len() {
        let at = l[i].at;
        let j = i + l[i..].iter().position(|x| x.at - at >= 1.0).unwrap_or(l.len() - i);
        l[i..j].sort_by(|p, q| p.a.total_cmp(&q.a));
        let mut open = false;
        for x in &l[i..j] { match out.last_mut() { Some(last) if open && x.a <= last.b + 1.5 => last.b = last.b.max(x.b), _ => { out.push(Bar { at, ..*x }); open = true } } }
        i = j;
    }
    out
}
/// Bir yolun yatay ve dikey kenarları. İnce dolu dikdörtgen de çizgidir; geniş dolgunun kenarı çizgi sayılmaz.
fn edges(d: &Belge, obj: H, r: Rect, put: &dyn Fn(f64, f64) -> Point, across: &mut Vec<Bar>, down: &mut Vec<Bar>) -> i32 {
    let m = d.m;
    let Rect { x, y, w, h } = r;
    unsafe {
        let (mut f, mut s): (c_int, c_int) = (0, 0);
        let (fill, stroke) = if (m.FPDFPath_GetDrawMode)(obj, &mut f, &mut s) != 0 { (f != 0, s != 0) } else { (true, false) };
        let clear = |read: unsafe extern "C" fn(H, *mut u32, *mut u32, *mut u32, *mut u32) -> c_int| { let [mut r, mut g, mut b, mut a] = [0; 4]; read(obj, &mut r, &mut g, &mut b, &mut a) != 0 && a == 0 };
        let line = stroke && !clear(m.FPDFPageObj_GetStrokeColor);
        if !line && !(fill && !clear(m.FPDFPageObj_GetFillColor)) { return 0 }
        if h < THIN { across.push(bar(x, x + w, y + h / 2.0)) }
        if w < THIN { down.push(bar(y, y + h, x + w / 2.0)) }
        if h < THIN || w < THIN || !line { return 0 }
        let n = (m.FPDFPath_CountSegments)(obj);
        if n > 4000 { return 0 }
        let mut from = [0.0, 0.0];
        let mut start = from;
        let mut side = |from: Point, to: Point| {
            let (l, t) = (from[0].min(to[0]), from[1].min(to[1]));
            let (dx, dy) = ((from[0] - to[0]).abs(), (from[1] - to[1]).abs());
            if dy < 0.5 && dx > 2.0 { across.push(bar(l, l + dx, t)) } else if dx < 0.5 && dy > 2.0 { down.push(bar(t, t + dy, l)) }
        };
        for i in 0..n {
            let s = (m.FPDFPath_GetPathSegment)(obj, i);
            let (mut a, mut b) = (0f32, 0f32);
            if (m.FPDFPathSegment_GetPoint)(s, &mut a, &mut b) == 0 { continue }
            let to = put(a as f64, b as f64);
            match (m.FPDFPathSegment_GetType)(s) { 2 => start = to, 0 => side(from, to), _ => {} }
            from = to;
            if (m.FPDFPathSegment_GetClose)(s) != 0 { side(from, start); from = start }
        }
        n
    }
}
pub struct Path<'a> { pub obj: H, pub rect: Rect, pub put: Box<dyn Fn(f64, f64) -> Point + 'a> }
/// `walls`: yazıları ayıran dikey çizgiler. Tek sözcüğü çevreleyen küçük çerçeve ayırmaz; tablo, kesişen çizgilerden ya da birkaç satır boyunca süren bir dikey çizgiden anlaşılır.
pub fn read_rules(d: &Belge, paths: &[Path]) -> Rules {
    let (mut across, mut down) = (vec![], vec![]);
    let mut read = 0;
    for p in paths { if read < 40000 { read += edges(d, p.obj, p.rect, &p.put, &mut across, &mut down) } }
    let long = |l: Vec<Bar>| -> Vec<Bar> { fuse(l).into_iter().filter(|l| l.b - l.a > 6.0).collect() };
    let (mut h, mut v) = (long(across), long(down));
    const NEAR: f64 = 2.5;
    let k = v.len();
    let mut up: Vec<usize> = (0..k + h.len()).collect();
    fn root(up: &mut [usize], b: usize) -> usize { let mut r = b; while up[r] != r { r = up[r] } up[b] = r; r }
    for (n, w) in v.iter().enumerate() {
        let lo = h.partition_point(|x| x.at < w.a - NEAR);
        for i in lo..h.len() {
            if h[i].at > w.b + NEAR { break }
            if w.at < h[i].a - NEAR || w.at > h[i].b + NEAR { continue }
            let (p, q) = (root(&mut up, n), root(&mut up, k + i));
            up[p] = q;
        }
    }
    let mut nets: Vec<(Vec<f64>, Vec<f64>)> = vec![Default::default(); up.len()];
    // İkisi de yerine göre sıralıdır; aynı hizadaki parçalar bir kez sayılır.
    let count = |l: &mut Vec<f64>, at: f64| if l.last().is_none_or(|x| at - x > NEAR) { l.push(at) };
    for (i, x) in h.iter_mut().enumerate() { x.net = root(&mut up, k + i); count(&mut nets[x.net].1, x.at) }
    for (i, x) in v.iter_mut().enumerate() { x.net = root(&mut up, i); count(&mut nets[x.net].0, x.at) }
    let table = |b: &Bar| { let (xs, ys) = &nets[b.net]; !xs.is_empty() && ys.len() > 1 && (xs.len() > 2 || ys.len() > 2 || ys[1] - ys[0] > 26.0) };
    for x in &mut h { x.grid = table(x) }
    v.retain(|x| x.b - x.a > 30.0 || table(x));
    Rules { across: h, walls: v }
}
