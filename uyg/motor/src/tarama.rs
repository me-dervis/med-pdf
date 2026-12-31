//! Yazı tanıma hattının (`pas/`) motora bağlandığı yer. Sayfalar tek süreçte, birçok iş parçacığında okunur; her iş parçacığı kendi PDFium kopyasını kullanır.
use crate::aile::{face, families};
use crate::altkume::subset;
use crate::belge::{Belge, EMPTY, R, View, fail, round};
use crate::isler::Env;
use crate::okuma::{self, Olay, Oturum};
use crate::pdfium::{self, Api, H};
use crate::tel::Bytes;
use serde::Deserialize;
use serde_json::json;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, CString, c_char, c_void};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

unsafe extern "C" { fn tess_dil(lang: *const c_char, data: *const c_char, size: usize); fn ag_bagla_c(); }

// --- PDFium kapısı: `pas/src/oturum.rs` belgeyi bu işlevlerle açar ve çizer.

/// Okunan belgenin baytları; bütün kopyalar aynısını kullanır.
static DATA: Mutex<Option<Arc<Vec<u8>>>> = Mutex::new(None);
/// Açık belge ve düzeltilecek sayfaların açısı.
struct Acik(Belge, RefCell<HashMap<i32, f64>>);
fn d<'a>(p: *const c_void) -> &'a Belge { unsafe { &(*(p as *const Acik)).0 } }
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_yukle(path: *const u16) -> *const c_void { unsafe {
    let n = (0..).take_while(|i| *path.add(*i) != 0).count();
    pdfium::copy(Path::new(&String::from_utf16_lossy(std::slice::from_raw_parts(path, n)))).map_or(std::ptr::null(), |m| m as *const Api as _)
} }
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_ac(m: *const c_void, _: *const u8, _: usize, password: *const c_char, _: bool) -> *mut c_void { unsafe {
    let Some(b) = DATA.lock().unwrap().clone() else { return std::ptr::null_mut() };
    Belge::open(&*(m as *const Api), b, &CStr::from_ptr(password).to_string_lossy()).map_or(std::ptr::null_mut(), |d| Box::into_raw(Box::new(Acik(d, RefCell::default()))) as _)
} }
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_kapat(p: *mut c_void) { drop(unsafe { Box::from_raw(p as *mut Acik) }) }
#[unsafe(no_mangle)]
extern "C" fn pdf_okunan(p: *const c_void) -> f64 { d(p).held() as f64 }
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_boy(p: *const c_void, page: i32, w: *mut f64, h: *mut f64) -> bool { d(p).with_page(page as usize, |x| { let s = d(p).size_of(x); unsafe { *w = s.0; *h = s.1 } Ok(()) }).is_ok() }
/// Sayfa çizilirken düzeltilir. Belgeye yazılmaz: PDFium bir sayfayı yazarken bütün belgeyi belleğe alır.
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_dondur(p: *const c_void, page: i32, angle: f64) -> bool { unsafe { &*(p as *const Acik) }.1.borrow_mut().insert(page, angle); true }
/// Eğri taranmış sayfayı ortası çevresinde düzeltir.
fn turn(d: &Belge, x: H, angle: f64) {
    unsafe {
        let (m, (w, h), mut cx, mut cy) = (d.m, d.size_of(x), 0.0, 0.0);
        let k = |v: f64| round(v * 100.0) as i32;
        (m.FPDF_DeviceToPage)(x, 0, 0, k(w), k(h), 0, k(w / 2.0), k(h / 2.0), &mut cx, &mut cy);
        let a = -angle * std::f64::consts::PI / 180.0;
        let (c, n) = (a.cos(), a.sin());
        for i in 0..(m.FPDFPage_CountObjects)(x) { (m.FPDFPageObj_Transform)((m.FPDFPage_GetObject)(x, i), c, n, -n, c, cx - cx * c + cy * n, cy - cx * n - cy * c) }
    }
}
#[unsafe(no_mangle)]
unsafe extern "C" fn pdf_ciz(p: *const c_void, page: i32, scale: f64, bare: bool, at: extern "C" fn(*mut c_void, i32, i32) -> *mut u8, to: *mut c_void) -> bool {
    unsafe { d(p).paint(page as usize, scale, View { printing: true, bare, ..Default::default() }, |x| if let Some(a) = (*(p as *const Acik)).1.borrow().get(&page) { turn(d(p), x, *a) }, |w, h| at(to, w, h)).is_ok() }
}

// --- Harf ölçüleri

/// Harflerin eni, mürekkep alanı ve kıyı boşlukları, yazı tipinin kendi çiziminden ölçülür.
fn glyphs(d: &Belge, family: &str, bold: bool) -> Vec<f64> {
    let m = d.m;
    let f = face(family, bold, false);
    let codes: Vec<u32> = (33..0x250).chain([0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022]).filter(|c| char::from_u32(*c).is_some_and(|c| f.has(c))).collect();
    let data = subset(&f.bytes, &codes, None).unwrap_or_else(|| f.bytes.to_vec());
    let font: H = unsafe { (m.FPDFText_LoadFont)(d.doc, data.as_ptr(), data.len() as u32, 2, 1) };
    let of = |code: u32| -> [f64; 5] { unsafe {
        let mut w = 0f32;
        let w = if (m.FPDFFont_GetGlyphWidth)(font, code, 1000.0, &mut w) != 0 { w as f64 / 1000.0 } else { 0.5 };
        let path = (m.FPDFFont_GetGlyphPath)(font, code, 1.0);
        let count = if path.is_null() { 0 } else { (m.FPDFGlyphPath_CountGlyphSegments)(path) };
        let pts: Vec<(i32, f64, f64)> = (0..count.max(0)).map(|i| { let g = (m.FPDFGlyphPath_GetGlyphPathSegment)(path, i); let (mut x, mut y) = (0f32, 0f32); (m.FPDFPathSegment_GetPoint)(g, &mut x, &mut y); ((m.FPDFPathSegment_GetType)(g), x as f64, y as f64) }).collect();
        let (mut a, mut px, mut py, mut sx, mut sy) = (0.0, 0.0, 0.0, 0.0, 0.0);
        let mut i = 0;
        macro_rules! to { ($x:expr, $y:expr) => {{ let (x, y) = ($x, $y); a += (px * y - x * py) / 2.0; px = x; py = y; }} }
        while i < pts.len() {
            let (kind, x, y) = pts[i];
            if kind == 2 { to!(sx, sy); (px, py, sx, sy) = (x, y, x, y) }
            else if kind == 1 && i + 2 < pts.len() {
                let ((ax, ay), (_, cx, cy), (_, ex, ey)) = ((px, py), pts[i + 1], pts[i + 2]);
                for q in 1..=4 { let t = q as f64 / 4.0; let u = 1.0 - t; to!(u * u * u * ax + 3.0 * u * u * t * x + 3.0 * u * t * t * cx + t * t * t * ex, u * u * u * ay + 3.0 * u * u * t * y + 3.0 * u * t * t * cy + t * t * t * ey) }
                i += 2;
            } else { to!(x, y) }
            i += 1;
        }
        to!(sx, sy);
        let _ = (px, py);
        if pts.is_empty() { return [w, f64::abs(a), 0.0, 0.0, 0.0] }
        let by = |f: fn(f64, f64) -> f64, k: fn(&(i32, f64, f64)) -> f64| pts.iter().map(k).reduce(f).unwrap();
        [w, f64::abs(a), by(f64::min, |p| p.1), w - by(f64::max, |p| p.1), by(f64::max, |p| p.2)]
    } };
    // Tipte bulunmayan bütün harfler aynı ölçüyü verir.
    [codes.len() as f64].into_iter().chain(of(0xe123)).chain(codes.iter().flat_map(|c| [*c as f64].into_iter().chain(of(*c)).collect::<Vec<_>>())).collect()
}
/// Kullanılabilecek yazı tipleri ve düz, kalın harflerinin ölçüleri.
fn fonts(m: &'static Api) -> R<&'static (String, Vec<f64>)> {
    static KNOWN: OnceLock<(String, Vec<f64>)> = OnceLock::new();
    if let Some(k) = KNOWN.get() { return Ok(k) }
    let have = families();
    let mut names: Vec<&str> = ["Arial", "Times New Roman", "Calibri", "Verdana"].into_iter().filter(|f| have.iter().any(|h| h == f)).collect();
    if names.is_empty() { names.push(&have[0]) }
    let d = Belge::open(m, Arc::new(EMPTY.to_vec()), "")?;
    let sizes = names.iter().flat_map(|f| [glyphs(&d, f, false), glyphs(&d, f, true)].concat()).collect();
    Ok(KNOWN.get_or_init(|| (names.join("\n"), sizes)))
}

// --- Oturum

/// Dil verilerinin klasörü.
fn data_folder() -> PathBuf { std::env::var_os("MEDPDF_DIL").map(PathBuf::from).unwrap_or_else(|| std::env::current_exe().ok().and_then(|p| Some(p.parent()?.join("dil"))).unwrap_or_default()) }
fn learn(lang: &str) -> R<()> {
    thread_local! { static KNOWN: RefCell<HashSet<String>> = RefCell::default(); }
    if !["tur", "eng"].contains(&lang) { return fail("Bu dil kurulu değil.") }
    if KNOWN.with_borrow(|k| k.contains(lang)) { return Ok(()) }
    let mut b = vec![];
    if std::fs::File::open(data_folder().join(format!("{lang}.traineddata.gz"))).and_then(|f| flate2::read::GzDecoder::new(f).read_to_end(&mut b)).is_err() { return fail("Bu dilin verisi bulunamadı.") }
    let name = CString::new(lang).unwrap();
    unsafe { ag_bagla_c(); tess_dil(name.as_ptr(), b.as_ptr().cast(), b.len()) }
    KNOWN.with_borrow_mut(|k| k.insert(lang.into()));
    Ok(())
}
/// PDFium kitaplığının yeri; kopyaları yanında `ad-1`, `ad-2` diye durur.
pub static LIB: OnceLock<PathBuf> = OnceLock::new();
fn copies() -> Vec<u16> {
    let Some(p) = LIB.get() else { return vec![0] };
    let (stem, ext) = (p.file_stem().unwrap_or_default().to_string_lossy().into_owned(), p.extension().unwrap_or_default().to_string_lossy().into_owned());
    (1..=8).map(|i| p.with_file_name(format!("{stem}-{i}.{ext}"))).filter(|f| f.exists()).flat_map(|f| f.to_string_lossy().encode_utf16().chain([0]).collect::<Vec<_>>()).chain([0]).collect()
}
struct Okunan(*mut Oturum);
impl Drop for Okunan { fn drop(&mut self) { unsafe { okuma::oturum_kapat(self.0) } *DATA.lock().unwrap() = None } }
thread_local! { static OPEN: RefCell<Option<Okunan>> = const { RefCell::new(None) }; }
/// `bare`: notlar ve form kutuları okunmaz. `team`: kaç sayfa birlikte okunur.
pub fn scan_open(env: &Env, bytes: Vec<u8>, password: &str, langs: &str, bare: bool, team: i32) -> R<()> {
    OPEN.take();
    langs.split('+').try_for_each(learn)?;
    let empty = (String::new(), vec![]);
    let (names, sizes) = if bare { fonts(env.m)? } else { &empty };
    let c = |s: &str| CString::new(s.replace('\0', "")).unwrap();
    let (password, langs, names, libs) = (c(password), c(langs), c(names), copies());
    let size = bytes.len();
    *DATA.lock().unwrap() = Some(Arc::new(bytes));
    let o = unsafe { okuma::oturum_ac(libs.as_ptr(), std::ptr::null(), size, password.as_ptr(), langs.as_ptr(), names.as_ptr(), sizes.as_ptr(), sizes.len(), bare, team) };
    if o.is_null() { return fail("Yazı tanıma başlatılamadı.") }
    OPEN.set(Some(Okunan(o)));
    Ok(())
}
#[derive(Deserialize)]
pub struct Task { page: i32, #[serde(default)] deskew: bool, #[serde(default)] raw: Option<Bytes>, #[serde(default)] font: Option<i32> }
/// İşleri sıraya koyar, biten her sayfayı bildirir; hepsi bitince döner.
pub fn scan_run(env: &Env, kind: i32, tasks: Vec<Task>) -> R<()> {
    OPEN.with_borrow(|o| {
        let Some(o) = o else { return fail("Okunacak belge açılmadı.") };
        for t in &tasks { let raw = t.raw.as_ref().map_or(&[][..], |b| &b.0); unsafe { okuma::oturum_is(o.0, kind, t.page, t.deskew, raw.as_ptr(), raw.len(), t.font.unwrap_or(0)) } }
        let mut left = tasks.len();
        while left > 0 {
            let mut at = [0usize; 6];
            let e: *mut Olay = unsafe { okuma::oturum_al(o.0, at.as_mut_ptr()) };
            if e.is_null() { std::thread::sleep(Duration::from_millis(5)); continue }
            let part = |p: usize, n: usize| if n == 0 { vec![] } else { unsafe { std::slice::from_raw_parts(p as *const u8, n) }.to_vec() };
            let parts = vec![Arc::new(part(at[2], at[3])), Arc::new(part(at[4], at[5]))];
            unsafe { okuma::oturum_birak(e) }
            if at[1] != 0 { left -= 1 }
            (env.send)(json!({ "reply": { "page": at[0], "state": at[1], "data": { "$b": 0 }, "picture": { "$b": 1 } } }), parts);
        }
        Ok(())
    })
}
