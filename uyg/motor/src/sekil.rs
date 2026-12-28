//! Not şekilleri. Noktalar sayfanın sol üst köşesine göredir; önizleme (shapes.ts) ile aynı yollar çizilir.
use crate::belge::{Rect, round};
use std::f64::consts::PI;

pub type Point = [f64; 2];
#[derive(Clone, Copy, PartialEq)]
pub enum Drawn { Arrow, Ring, Polygon, Polyline, Cloud, Cross, Check, Dot, Caret, Clip }
#[derive(Clone, Copy)]
pub enum Seg { M(Point), L(Point), C(Point, Point, Point), Z }
const HEAD: f64 = 5.0;
const PUFF: f64 = 7.0;
pub fn is_filled(s: Drawn) -> bool { matches!(s, Drawn::Dot | Drawn::Caret) }
/// Çizginin, noktaların dışına ne kadar taşabileceği.
pub fn overhang(s: Drawn, pen: f64) -> f64 { match s { Drawn::Arrow => pen * (HEAD + 1.0), Drawn::Cloud => PUFF + pen, _ => pen } }
pub fn around(p: &[Point], grow: f64) -> Rect {
    let (mut a, mut b) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for q in p { for k in 0..2 { a[k] = a[k].min(q[k]); b[k] = b[k].max(q[k]) } }
    let (x, y) = (a[0] - grow, a[1] - grow);
    Rect { x, y, w: b[0] + grow - x, h: b[1] + grow - y }
}
pub fn corners(r: Rect) -> [Point; 2] { [[r.x, r.y], [r.x + r.w, r.y + r.h]] }
fn poly(o: &mut Vec<Seg>, p: &[Point]) { for (i, &q) in p.iter().enumerate() { o.push(if i == 0 { Seg::M(q) } else { Seg::L(q) }) } }
pub fn arrow_head(o: &mut Vec<Seg>, from: Point, to: Point, pen: f64) {
    let turn = (to[1] - from[1]).atan2(to[0] - from[0]);
    let [a, b] = [2.6, -2.6].map(|s| [to[0] + (turn + s).cos() * pen * HEAD, to[1] + (turn + s).sin() * pen * HEAD]);
    poly(o, &[a, to, b]);
}
/// SVG'nin küçük yayı (dönüşsüz): çeyrek daireden büyük olmayan Bézier parçalarına bölünür.
fn arc(o: &mut Vec<Seg>, from: Point, mut rx: f64, mut ry: f64, sweep: bool, to: Point) {
    if from == to { return }
    if rx <= 0.0 || ry <= 0.0 { o.push(Seg::L(to)); return }
    let (dx, dy) = ((from[0] - to[0]) / 2.0, (from[1] - to[1]) / 2.0);
    let need = (dx / rx).powi(2) + (dy / ry).powi(2);
    if need > 1.0 { rx *= need.sqrt(); ry *= need.sqrt() }
    let d = (rx * dy).powi(2) + (ry * dx).powi(2);
    let k = (((rx * ry).powi(2) - d).max(0.0) / d).sqrt() * if sweep { 1.0 } else { -1.0 };
    let (cx, cy) = (k * rx * dy / ry, -k * ry * dx / rx);
    let c = [cx + (from[0] + to[0]) / 2.0, cy + (from[1] + to[1]) / 2.0];
    let a = ((dy - cy) / ry).atan2((dx - cx) / rx);
    let mut t = ((-dy - cy) / ry).atan2((-dx - cx) / rx) - a;
    if sweep && t < 0.0 { t += 2.0 * PI } else if !sweep && t > 0.0 { t -= 2.0 * PI }
    let n = (t.abs() / (PI / 2.0 + 1e-9)).ceil().max(1.0) as usize;
    let s = t / n as f64;
    let h = 4.0 / 3.0 * (s / 4.0).tan();
    for i in 0..n {
        let (u, v) = (a + s * i as f64, a + s * (i + 1) as f64);
        let at = |x: f64, y: f64| [c[0] + rx * x, c[1] + ry * y];
        o.push(Seg::C(at(u.cos() - h * u.sin(), u.sin() + h * u.cos()), at(v.cos() + h * v.sin(), v.sin() - h * v.cos()), if i + 1 == n { to } else { at(v.cos(), v.sin()) }));
    }
}
fn cloud(o: &mut Vec<Seg>, p: &[Point]) {
    let next = |i: usize| p[(i + 1) % p.len()];
    let area: f64 = p.iter().enumerate().map(|(i, a)| { let b = next(i); a[0] * b[1] - b[0] * a[1] }).sum();
    o.push(Seg::M(p[0]));
    for (i, a) in p.iter().enumerate() {
        let b = next(i);
        let long = (b[0] - a[0]).hypot(b[1] - a[1]);
        let n = round(long / (PUFF * 1.7)).max(1.0);
        let r = (long / n * 0.55).max(0.1);
        let mut at = *a;
        for j in 1..=n as usize { let t = j as f64 / n; let q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; arc(o, at, r, r, area > 0.0, q); at = q }
    }
    o.push(Seg::Z);
}
/// Kutu biçimli şekiller iki köşeyle, ötekiler kendi noktalarıyla verilir.
pub fn path(s: Drawn, p: &[Point], pen: f64) -> Vec<Seg> {
    let mut o = vec![];
    let Rect { x, y, w, h } = around(p, 0.0);
    let at = |a: f64, b: f64| [x + w * a, y + h * b];
    match s {
        Drawn::Polyline => poly(&mut o, p),
        Drawn::Arrow => { poly(&mut o, p); arrow_head(&mut o, p[0], p[1], pen) }
        Drawn::Polygon => { poly(&mut o, p); o.push(Seg::Z) }
        Drawn::Cloud => cloud(&mut o, p),
        Drawn::Cross => { poly(&mut o, &[at(0.14, 0.14), at(0.86, 0.86)]); poly(&mut o, &[at(0.86, 0.14), at(0.14, 0.86)]) }
        Drawn::Check => poly(&mut o, &[at(0.1, 0.55), at(0.38, 0.84), at(0.9, 0.16)]),
        Drawn::Caret => { poly(&mut o, &[at(0.0, 1.0), at(0.5, 0.0), at(1.0, 1.0), at(0.5, 0.72)]); o.push(Seg::Z) }
        Drawn::Clip => {
            poly(&mut o, &[at(0.68, 0.3), at(0.68, 0.72)]);
            arc(&mut o, at(0.68, 0.72), w * 0.18, w * 0.18, true, at(0.32, 0.72));
            o.push(Seg::L(at(0.32, 0.24)));
            arc(&mut o, at(0.32, 0.24), w * 0.13, w * 0.13, true, at(0.58, 0.24));
            o.push(Seg::L(at(0.58, 0.68)));
        }
        Drawn::Ring => {
            // Kalem kutunun içinde kalır.
            let i = (pen / 2.0).min(w / 2.0).min(h / 2.0);
            let (l, t, r, b) = (x + i, y + i, x + w - i, y + h - i);
            let c = (r - l).min(b - t) / 2.0;
            o.push(Seg::M([l + c, t]));
            for (a, q) in [([r - c, t], [r, t + c]), ([r, b - c], [r - c, b]), ([l + c, b], [l, b - c]), ([l, t + c], [l + c, t])] { o.push(Seg::L(a)); arc(&mut o, a, c, c, true, q) }
            o.push(Seg::Z);
        }
        Drawn::Dot => {
            let (l, t, r, b) = (x + w * 0.2, y + h * 0.2, x + w * 0.8, y + h * 0.8);
            let (rx, ry, m) = ((r - l) / 2.0, (b - t) / 2.0, (t + b) / 2.0);
            o.push(Seg::M([l, m]));
            arc(&mut o, [l, m], rx, ry, true, [r, m]);
            arc(&mut o, [r, m], rx, ry, true, [l, m]);
            o.push(Seg::Z);
        }
    }
    o
}
