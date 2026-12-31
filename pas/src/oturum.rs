//! Oturum: açık belge, okuyucular ve sıradaki sayfalar. Sayfalar iş parçacıklarına dağılır; biten sonuç sıraya konur, JS oradan alır.
use crate::okur::{Hata, Okur, Sayfa};
use crate::resim::{Cizgi, Resim, Yer, blobs, erase, jpeg, paper, undot, unline};
use crate::yazi::{Aile, Ham, HamSayfa, Harf, Simge, Tip, family, fit_words, layer, lift_read};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::{CStr, CString, c_char, c_void};
use std::fmt::Write;
use std::sync::atomic::Ordering::Relaxed;
use std::ops::{Deref, DerefMut};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;

unsafe extern "C" {
    fn pdf_yukle(path: *const u16) -> *mut c_void;
    fn pdf_ac(m: *mut c_void, data: *const u8, size: usize, password: *const c_char, form: bool) -> *mut c_void;
    fn pdf_kapat(d: *mut c_void);
    fn pdf_okunan(d: *const c_void) -> f64;
    fn pdf_boy(d: *mut c_void, page: i32, w: *mut f64, h: *mut f64) -> bool;
    fn pdf_dondur(d: *mut c_void, page: i32, angle: f64) -> bool;
    fn pdf_ciz(d: *mut c_void, page: i32, scale: f64, bare: bool, at: extern "C" fn(*mut c_void, i32, i32) -> *mut u8, to: *mut c_void) -> bool;
}
type Gorev = Box<dyn FnOnce(*mut c_void) + Send>;
/// PDFium verilerinin bir bölümünü iş parçacığına özel tutar; her kopya yalnızca kendisini açan iş parçacığında çalışır.
static LIBS: OnceLock<Vec<Mutex<Sender<Gorev>>>> = OnceLock::new();
fn load(path: Vec<u16>) -> Option<Mutex<Sender<Gorev>>> {
    let (to, jobs) = channel::<Gorev>();
    let (ok, ready) = channel();
    std::thread::Builder::new().stack_size(16 << 20).spawn(move || {
        let m = unsafe { pdf_yukle(path.as_ptr()) };
        let _ = ok.send(!m.is_null());
        if !m.is_null() { for f in jobs { f(m) } }
    }).ok()?;
    ready.recv().ok()?.then(|| Mutex::new(to))
}
/// İşi kopyanın kendi iş parçacığında yaptırır, bitmesini bekler.
fn on<T: Send>(lib: usize, f: impl FnOnce(*mut c_void) -> T + Send) -> T {
    let (back, wait) = channel();
    let f: Box<dyn FnOnce(*mut c_void) + Send + '_> = Box::new(move |m| { let _ = back.send(f(m)); });
    // İş bitmeden dönülmez; kapatılan değerler o ana dek yaşar.
    let f: Gorev = unsafe { std::mem::transmute(f) };
    LIBS.get().unwrap()[lib].lock().unwrap().send(f).unwrap();
    wait.recv().unwrap()
}
/// PDFium'un bir kopyasında açık belge. `turned`: bu kopyada düzeltilmiş sayfalar.
struct Belge { lib: usize, d: usize, start: f64, turned: HashSet<i32> }
/// Belge, okuduğu görüntüleri kapanana dek bellekte tutar; bu kadar okuyunca yeniden açılır.
const HELD: f64 = 32.0 * 1048576.0;
extern "C" fn room(to: *mut c_void, w: i32, h: i32) -> *mut u8 { let r = unsafe { &mut *(to as *mut Resim) }; r.w = w as usize; r.h = h as usize; r.data = Vec::with_capacity(r.w * r.h * 4); r.data.as_mut_ptr() }

#[derive(Clone, Copy, PartialEq)]
enum Tur { Oku, Ciz, Ara }
struct Is { kind: Tur, page: i32, deskew: bool, raw: Vec<u8>, font: usize }
/// `state`: 0 başladı, 1 bitti, 2 olmadı. `data`: ham sayfa, JSON ya da hata yazısı.
pub struct Olay { page: i32, state: i32, data: Vec<u8>, pic: Vec<u8> }
struct Ortak {
    data: (usize, usize), password: CString, langs: String, bare: bool, fonts: Vec<Aile>,
    docs: Mutex<Vec<Belge>>, free: Condvar,
    /// Bekleyen işler ve “artık iş gelmeyecek”.
    jobs: Mutex<(VecDeque<Is>, bool)>, bell: Condvar, out: Mutex<VecDeque<Olay>>
}
pub struct Oturum { all: Arc<Ortak>, team: Vec<JoinHandle<()>> }

/// Alınan kopya, iş bitince geri döner.
struct Elde<'a> { b: Option<Belge>, all: &'a Ortak }
impl Deref for Elde<'_> { type Target = Belge; fn deref(&self) -> &Belge { self.b.as_ref().unwrap() } }
impl DerefMut for Elde<'_> { fn deref_mut(&mut self) -> &mut Belge { self.b.as_mut().unwrap() } }
impl Drop for Elde<'_> { fn drop(&mut self) { self.all.docs.lock().unwrap().extend(self.b.take()); self.all.free.notify_one() } }

impl Ortak {
    /// Boştaki kopyayı alır; hepsi doluysa ilk boşalanı bekler.
    fn doc(&self) -> Result<Elde<'_>, Hata> {
        let b = { let mut q = self.docs.lock().unwrap(); loop { if let Some(b) = q.pop() { break b } q = self.free.wait(q).unwrap() } };
        let mut g = Elde { b: Some(b), all: self };
        let (lib, d) = (g.lib, g.d);
        if d != 0 && unsafe { pdf_okunan(d as _) } - g.start > HELD { on(lib, move |_| unsafe { pdf_kapat(d as _) }); g.d = 0; g.turned.clear() }
        if g.d == 0 { g.d = on(lib, |m| unsafe { pdf_ac(m, self.data.0 as _, self.data.1, self.password.as_ptr(), !self.bare) } as usize); if g.d != 0 { g.start = unsafe { pdf_okunan(g.d as _) } } }
        if g.d == 0 { Err(Hata::Diger("Belge açılamadı.")) } else { Ok(g) }
    }
    fn draw(&self, page: i32, dpi: f64, angle: f64) -> Result<Resim, Hata> {
        let mut g = self.doc()?;
        let (lib, d) = (g.lib, g.d);
        if angle != 0.0 && g.turned.insert(page) && !on(lib, move |_| unsafe { pdf_dondur(d as _, page, angle) }) { return Err(Hata::Diger("Sayfa güncellenemedi.")) }
        let mut r = Resim { data: vec![], w: 0, h: 0 };
        let to = &mut r;
        if !on(lib, move |_| unsafe { pdf_ciz(d as _, page, dpi / 72.0, self.bare, room, to as *mut _ as _) }) { return Err(Hata::Diger("Sayfa çizilemedi.")) }
        unsafe { r.data.set_len(r.w * r.h * 4) }
        Ok(r)
    }
    fn dpi(&self, page: i32) -> Result<f64, Hata> {
        let g = self.doc()?;
        let d = g.d;
        let (ok, w, h) = on(g.lib, move |_| { let (mut w, mut h) = (0.0, 0.0); let ok = unsafe { pdf_boy(d as _, page, &mut w, &mut h) }; (ok, w, h) });
        if !ok { return Err(Hata::Diger("Sayfa okunamadı.")) }
        Ok((5000.0 / w.max(h) * 72.0).min(300.0))
    }
    fn run(&self, j: &Is, reader: &mut Option<Okur>) -> Result<(Vec<u8>, Vec<u8>), Hata> {
        if j.kind == Tur::Ciz {
            let p = unpack(&j.raw).ok_or(Hata::Diger("Okunan sayfa bozuk."))?;
            let f = &self.fonts[family(&p.votes, j.font)];
            let (words, left) = fit_words(&p.raw, f);
            let pic = if words.is_empty() { vec![] } else {
                let mut r = self.draw(j.page, p.dpi, p.angle)?;
                for w in &words { erase(&mut r, p.dpi / 72.0, w.ink) }
                jpeg(&r, 88)
            };
            let mut s = format!("{{\"formulas\":{},\"dpi\":{},\"angle\":{},\"confidence\":{},\"skipped\":{},\"words\":[", p.formulas, p.dpi, p.angle, p.confidence, p.skipped + left);
            for (i, w) in words.iter().enumerate() {
                let q = w.ink;
                let _ = write!(s, "{}{{\"text\":{},\"x\":{},\"base\":{},\"ink\":{{\"x\":{},\"y\":{},\"w\":{},\"h\":{}}},\"size\":{},\"stretch\":{},\"bold\":{},\"italic\":{},\"color\":{:?},\"family\":{}}}", if i > 0 { "," } else { "" }, quote(w.text), w.x, w.base, q.x, q.y, q.w, q.h, w.size, w.stretch, w.bold, w.italic, w.color, quote(&f.name));
            }
            s += "],\"rules\":[";
            for (i, r) in p.rules.iter().enumerate() { let _ = write!(s, "{}{{\"down\":{},\"at\":{},\"a\":{},\"b\":{},\"thick\":{},\"color\":{:?}}}", if i > 0 { "," } else { "" }, r.down, r.at, r.a, r.b, r.thick, r.color); }
            return Ok(((s + "]}").into_bytes(), pic));
        }
        let dpi = self.dpi(j.page)?;
        let mut show = |angle: f64| -> Result<Sayfa, Hata> {
            let mut pic = self.draw(j.page, dpi, angle)?;
            let mut p = paper(&pic);
            let bars = unline(&mut p, &mut pic, dpi);
            let marks = blobs(&p, dpi);
            let marks = undot(&mut p, marks, dpi);
            Ok(Sayfa { pic, p, bars, marks })
        };
        if reader.is_none() { *reader = Some(Okur::new(&self.langs)?) }
        let r = reader.as_mut().unwrap();
        if j.kind == Tur::Oku { return Ok((pack(&lift_read(r, dpi, &self.fonts, &mut show)?), vec![])) }
        let own = if std::env::var_os("MEDPDF_TESSERACT").is_some() { None } else {
            r.quick(j.deskew, &mut |angle| { let p = self.draw(j.page, dpi, angle)?; Ok((p.data.chunks_exact(4).map(|c| ((c[0] as u32 * 77 + c[1] as u32 * 150 + c[2] as u32 * 29) >> 8) as u8).collect(), p.w, p.h)) })?
        };
        let (angle, lines) = match own { Some(q) => q, None => { let (a, _, l) = r.read(j.deskew, &mut show)?; (a, l) } };
        let words = layer(&lines, dpi);
        let mean = words.iter().map(|w| w.conf).sum::<f64>() / words.len().max(1) as f64;
        let mut s = format!("{{\"angle\":{angle},\"words\":{},\"confidence\":{mean},\"items\":[", words.len());
        for (i, w) in words.iter().enumerate() { let _ = write!(s, "{}{{\"kind\":\"text\",\"hidden\":true,\"text\":{},\"x\":{},\"y\":{},\"width\":{},\"size\":{}}}", if i > 0 { "," } else { "" }, quote(&w.text), w.x, w.y, w.width, w.size); }
        Ok(((s + "]}").into_bytes(), vec![]))
    }
    fn work(&self) {
        let mut reader = None;
        loop {
            let j = {
                let mut q = self.jobs.lock().unwrap();
                loop { if let Some(j) = q.0.pop_front() { break j } if q.1 { return } q = self.bell.wait(q).unwrap() }
            };
            let say = |state, data, pic| self.out.lock().unwrap().push_back(Olay { page: j.page, state, data, pic });
            say(0, vec![], vec![]);
            // Bir sayfanın hatası diğerlerini düşürmez.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run(&j, &mut reader))) {
                Ok(Ok((data, pic))) => say(1, data, pic),
                bad => { reader = None; say(2, match bad { Ok(Err(Hata::Diger(t))) => t, _ => "Bu sayfada okuma beklenmedik şekilde durdu." }.into(), vec![]) }
            }
        }
    }
}
fn quote(t: &str) -> String { let mut s = String::from("\""); for c in t.chars() { match c { '"' | '\\' => { s.push('\\'); s.push(c) } c if c < ' ' => { let _ = write!(s, "\\u{:04x}", c as u32); } c => s.push(c) } } s.push('"'); s }

// --- Okunan sayfa ana süreçte bekler: iş süreci çökse de okunmuş sayfalar kaybolmaz.
fn pack(p: &HamSayfa) -> Vec<u8> {
    let mut o = vec![];
    let mut n = |v: &[f64]| for x in v { o.extend(x.to_le_bytes()) };
    n(&[p.votes.len() as f64]); n(&p.votes);
    n(&[p.raw.len() as f64, p.rules.len() as f64, p.formulas as f64, p.dpi, p.angle, p.confidence, p.skipped as f64]);
    for r in &p.rules { n(&[r.down as u8 as f64, r.at, r.a, r.b, r.thick, r.color[0] as f64, r.color[1] as f64, r.color[2] as f64]) }
    for w in &p.raw { n(&[w.conf, w.ink.x, w.ink.y, w.ink.w, w.ink.h, w.cover.x, w.cover.y, w.cover.w, w.cover.h, w.base, w.line as f64, w.area, w.slant, w.color[0] as f64, w.color[1] as f64, w.color[2] as f64, w.ups.len() as f64, w.text.len() as f64]); for u in &w.ups { n(&[u.ink.x, u.ink.y, u.ink.w, u.ink.h, u.text.len() as f64]) } }
    for w in &p.raw { o.extend(w.text.bytes()); for u in &w.ups { o.extend(u.text.bytes()) } }
    o
}
fn unpack(b: &[u8]) -> Option<HamSayfa> {
    let mut at = 0;
    let mut n = || { let v = b.get(at..at + 8)?; at += 8; Some(f64::from_le_bytes(v.try_into().unwrap())) };
    let mut p = HamSayfa::default();
    for _ in 0..n()? as usize { p.votes.push(n()?) }
    let (words, rules) = (n()? as usize, n()? as usize);
    p.formulas = n()? as u32; p.dpi = n()?; p.angle = n()?; p.confidence = n()?; p.skipped = n()? as u32;
    for _ in 0..rules { p.rules.push(Cizgi { down: n()? != 0.0, at: n()?, a: n()?, b: n()?, thick: n()?, color: [n()? as u8, n()? as u8, n()? as u8] }) }
    let mut sizes = vec![];
    for _ in 0..words {
        let mut w = Ham { conf: n()?, ink: Yer { x: n()?, y: n()?, w: n()?, h: n()? }, cover: Yer { x: n()?, y: n()?, w: n()?, h: n()? }, base: n()?, line: n()? as u32, area: n()?, slant: n()?, color: [n()? as u8, n()? as u8, n()? as u8], ..Default::default() };
        let ups = n()? as usize;
        let mut s = vec![n()? as usize];
        for _ in 0..ups { w.ups.push(Simge { ink: Yer { x: n()?, y: n()?, w: n()?, h: n()? }, text: String::new() }); s.push(n()? as usize) }
        p.raw.push(w); sizes.push(s);
    }
    let mut t = |k: usize| { let v = b.get(at..at + k)?; at += k; String::from_utf8(v.to_vec()).ok() };
    for (w, s) in p.raw.iter_mut().zip(sizes) { w.text = t(s[0])?; for (u, k) in w.ups.iter_mut().zip(&s[1..]) { u.text = t(*k)? } }
    Some(p)
}
/// Yazı tiplerinin harf ölçüleri. Her tip: harf sayısı, bulunmayan harfin beş ölçüsü, sonra her harfin kodu ve beş ölçüsü.
fn fonts(names: &str, v: &[f64]) -> Vec<Aile> {
    let mut at = 0;
    let mut n = || { at += 1; v[at - 1] };
    let mut tip = || { let k = n() as usize; let mut one = || Harf { w: n(), a: n(), l: n(), r: n(), t: n() }; let none = one(); let mut known = HashMap::new(); for _ in 0..k { let c = n(); let h = Harf { w: n(), a: n(), l: n(), r: n(), t: n() }; if let Some(c) = char::from_u32(c as u32) { known.insert(c, h); } } Tip { known, none } };
    names.split('\n').filter(|x| !x.is_empty()).map(|x| Aile { name: x.into(), plain: tip(), bold: tip() }).collect()
}

/// `libs`: PDFium kopyalarının yolları (her biri sıfırla, liste boş yolla biter). `bare`: notlar ve form kutuları çizilmez.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oturum_ac(libs: *const u16, data: *const u8, size: usize, password: *const c_char, langs: *const c_char, names: *const c_char, sizes: *const f64, count: usize, bare: bool, team: i32) -> *mut Oturum { unsafe {
    let libs = LIBS.get_or_init(|| { let mut v = vec![]; let mut p = libs; while *p != 0 { let mut path = vec![]; while *p != 0 { path.push(*p); p = p.add(1) } path.push(0); p = p.add(1); v.extend(load(path)) } v });
    if libs.is_empty() { return std::ptr::null_mut() }
    let team = team.max(1) as usize;
    let all = Arc::new(Ortak {
        data: (data as usize, size), password: CStr::from_ptr(password).into(), langs: CStr::from_ptr(langs).to_string_lossy().into(), bare,
        fonts: fonts(&CStr::from_ptr(names).to_string_lossy(), if count > 0 { std::slice::from_raw_parts(sizes, count) } else { &[] }),
        docs: Mutex::new((0..libs.len().min(team)).map(|lib| Belge { lib, d: 0, start: 0.0, turned: HashSet::new() }).collect()), free: Condvar::new(),
        jobs: Mutex::new((VecDeque::new(), false)), bell: Condvar::new(), out: Mutex::new(VecDeque::new())
    });
    let team = (0..team).map(|_| { let a = all.clone(); std::thread::Builder::new().stack_size(16 << 20).spawn(move || a.work()).unwrap() }).collect();
    Box::into_raw(Box::new(Oturum { all, team }))
} }
/// `kind`: 0 oku, 1 çiz (`raw` okunan sayfa, `font` belgenin yazı tipi), 2 arama katmanı.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oturum_is(o: *const Oturum, kind: i32, page: i32, deskew: bool, raw: *const u8, size: usize, font: i32) { unsafe {
    let a = &(*o).all;
    let raw = if size > 0 { std::slice::from_raw_parts(raw, size).to_vec() } else { vec![] };
    a.jobs.lock().unwrap().0.push_back(Is { kind: match kind { 0 => Tur::Oku, 1 => Tur::Ciz, _ => Tur::Ara }, page, deskew, raw, font: font.max(0) as usize });
    a.bell.notify_one();
} }
/// Sıradaki sonuç; yoksa boş. `at`: sayfa, durum, veri, veri boyu, resim, resim boyu.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oturum_al(o: *const Oturum, at: *mut usize) -> *mut Olay { unsafe {
    let Some(e) = (&*o).all.out.lock().unwrap().pop_front() else { return std::ptr::null_mut() };
    for (i, v) in [e.page as usize, e.state as usize, e.data.as_ptr() as usize, e.data.len(), e.pic.as_ptr() as usize, e.pic.len()].into_iter().enumerate() { *at.add(i) = v }
    Box::into_raw(Box::new(e))
} }
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oturum_birak(e: *mut Olay) { drop(unsafe { Box::from_raw(e) }) }
/// Bekleyen işler atılır, sürenlerin bitmesi beklenir.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn oturum_kapat(o: *mut Oturum) {
    let o = unsafe { Box::from_raw(o) };
    { let mut q = o.all.jobs.lock().unwrap(); q.0.clear(); q.1 = true }
    o.all.bell.notify_all();
    for t in o.team { let _ = t.join(); }
    for g in o.all.docs.lock().unwrap().iter() { let d = g.d; if d != 0 { on(g.lib, move |_| unsafe { pdf_kapat(d as _) }) } }
}
/// Testte sıradaki `n` okuma çökmüş sayılır.
#[unsafe(no_mangle)]
pub extern "C" fn oturum_cokme(n: i32) { crate::okur::DENEME.store(n, Relaxed) }
/// Okunan sayfa ana sürece gidip gelince değişmez; kesik veri çökertmez.
#[allow(dead_code)]
pub fn gidip_gelme() {
    let ink = Yer { x: 1.5, y: 2.0, w: 3.0, h: 4.0 };
    let p = HamSayfa { formulas: 2, dpi: 200.0, angle: 0.3, confidence: 91.5, skipped: 4, votes: vec![0.1, 0.2], rules: vec![Cizgi { down: true, at: 1.0, a: 2.0, b: 3.0, thick: 0.5, color: [1, 2, 3] }], raw: vec![Ham { text: "ığüş".into(), conf: 90.0, ink, cover: ink, ups: vec![Simge { text: "2".into(), ink }], base: 5.0, line: 7, area: 8.0, slant: 1.1, color: [9, 8, 7] }] };
    let b = pack(&p);
    let q = unpack(&b).unwrap();
    assert_eq!(pack(&q), b);
    assert_eq!((q.raw[0].text.as_str(), q.raw[0].ups[0].text.as_str(), q.skipped, q.rules[0].color), ("ığüş", "2", 4, [1, 2, 3]));
    for n in 0..b.len() { assert!(unpack(&b[..n]).is_none()) }
}
