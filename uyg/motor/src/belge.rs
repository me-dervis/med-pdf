//! Tek bir PDF'in PDFium üzerindeki sahibi: açma, okuma, çizim, sayfa işleri ve kayıt.
use crate::ara::{self, FindOptions, MAX_HITS, blank};
use crate::onar::{self, Dotted, Drawn};
use crate::tel::Bytes;
use crate::pdfium::{Api, FileAccess, FileWrite, FormInfo, H};
use crate::yon;
use chrono::{Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::ffi::{CString, c_int, c_ulong, c_void};
use std::ptr::{null, null_mut};
use std::rc::Rc;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Kind { Password, Invalid, Failed }
#[derive(Debug, Clone, Serialize)]
pub struct PdfError { pub code: Kind, pub message: String }
pub type R<T> = Result<T, PdfError>;
pub fn fail<T>(m: impl Into<String>) -> R<T> { Err(PdfError { code: Kind::Failed, message: m.into() }) }

#[derive(Serialize, Clone, Copy, PartialEq)]
pub struct PageSize { pub width: f64, pub height: f64 }
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect { pub x: f64, pub y: f64, pub w: f64, pub h: f64 }
#[derive(Serialize)]
pub struct Attachment { pub key: String, pub name: String, pub size: usize, pub page: Option<usize> }
#[derive(Serialize)]
pub struct OutlineItem { pub title: String, pub page: Option<i32>, pub children: Vec<OutlineItem> }
/// Yer iminin gösterdiği yer, dosyada yazdığı gibi: görünüm türü ve sayıları. `view` 1 ise sayılar sol, üst ve büyütmedir.
#[derive(Clone, Debug, PartialEq)]
pub struct Hedef { pub page: usize, pub view: c_ulong, pub nums: Vec<Option<f32>> }
/// `heading`: hiç hedefi olmayan, altındakileri toplayan başlık.
#[derive(Clone, Debug, PartialEq)]
pub struct YerImi { pub title: String, pub to: Option<Hedef>, pub heading: bool, pub children: Vec<YerImi> }
#[derive(Serialize)]
pub struct DocInfo { pub pages: Vec<PageSize>, pub title: String, pub signatures: i32, pub encrypted: bool, pub attachments: Vec<Attachment>, pub outline: Vec<OutlineItem> }
#[derive(Serialize)]
pub struct TextRun { #[serde(flatten)] pub rect: Rect, pub text: String, #[serde(skip_serializing_if = "Option::is_none")] pub edges: Option<Vec<f64>> }
#[derive(Serialize)]
pub struct SearchHit { pub page: usize, pub rects: Vec<Rect> }
#[derive(Serialize)]
pub struct Allowed { pub print: bool, pub change: bool, pub copy: bool, pub note: bool }
#[derive(Serialize)]
pub struct Properties { pub title: String, pub author: String, pub subject: String, pub keywords: String, pub creator: String, pub producer: String, pub created: Option<i64>, pub modified: Option<i64>, pub version: String, pub tagged: bool, pub allowed: Option<Allowed> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawSignature { pub byte_range: Vec<i32>, pub contents: Bytes, pub sub_filter: String, pub reason: String, pub time: String, pub doc_mdp: u32 }
#[derive(Serialize)]
pub struct CharBox { #[serde(flatten)] pub rect: Rect, pub c: String, pub gap: bool }
pub struct Bitmap { pub width: i32, pub height: i32, pub data: Vec<u8> }
#[derive(Clone, Copy, Default)]
pub struct View { pub printing: bool, /// Ekrandaki okuma görünümü.
    pub crisp: bool, /// Not ve form kutuları olmadan.
    pub bare: bool }

const MAX_PIXELS: f64 = 40_000_000.0;
/// JS'in `Math.round` kuralı: yarım, yukarı yuvarlanır.
pub fn round(x: f64) -> f64 { (x + 0.5).floor() }
pub fn utf16(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
fn from16(b: &[u16]) -> String { String::from_utf16_lossy(b.strip_prefix(&[0xfeff]).unwrap_or(b)) }

/// "D:20261224153000+03'00'" biçimi; eksik parçalar en küçük değeri alır, dilim yoksa yerel saat sayılır.
pub fn pdf_date(s: &str) -> Option<i64> {
    let s = s.trim_matches(blank);
    let b = s.strip_prefix("D:").unwrap_or(s).as_bytes();
    let num = |at: usize, n: usize| -> Option<u32> { let p = b.get(at..at + n)?; p.iter().all(u8::is_ascii_digit).then(|| p.iter().fold(0, |v, c| v * 10 + (c - b'0') as u32)) };
    let y = num(0, 4)?;
    let mut at = 4;
    let mut part = [1, 1, 0, 0, 0];
    for v in &mut part { match num(at, 2) { Some(x) => { *v = x; at += 2 } None => break } }
    let [mo, d, h, mi, se] = part;
    let t = NaiveDate::from_ymd_opt(y as i32, mo, 1)?.and_hms_opt(h, mi, se)?;
    if !(1..=31).contains(&d) { return None }
    // JS'teki gibi: 31 Şubat, Mart'a taşar.
    let t = t + chrono::Duration::days(d as i64 - 1);
    match b.get(at) {
        Some(b'Z') => Some(t.and_utc().timestamp_millis()),
        Some(&c @ (b'+' | b'-')) if num(at + 1, 2).is_some() => {
            let zh = num(at + 1, 2)? as i64;
            let q = at + 3 + (b.get(at + 3) == Some(&b'\'')) as usize;
            let shift = (zh * 60 + num(q, 2).unwrap_or(0) as i64) * if c == b'+' { 1 } else { -1 };
            Some(t.and_utc().timestamp_millis() - shift * 60_000)
        }
        _ => Local.from_local_datetime(&t).earliest().map(|t| t.timestamp_millis())
    }
}

/// Belgenin baytları. PDFium okudukça `read` artar; açılan görüntüler belge kapanana dek bellekte kalır.
struct Source { access: FileAccess, data: Arc<Vec<u8>>, read: Cell<usize> }
unsafe extern "C" fn get_block(p: H, at: c_ulong, to: *mut u8, len: c_ulong) -> c_int {
    let s = unsafe { &*(p as *const Source) };
    let (at, len) = (at as usize, len as usize);
    let Some(b) = at.checked_add(len).and_then(|end| s.data.get(at..end)) else { return 0 };
    unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), to, len) };
    s.read.set(s.read.get() + len);
    1
}
/// Kaydı toplar; dosya `known` ile başlıyorsa yalnızca sonrası tutulur.
#[repr(C)]
struct Sink<'a> { write: FileWrite, known: &'a [u8], seen: usize, out: Vec<u8> }
unsafe extern "C" fn write_block(w: *mut FileWrite, from: *const c_void, len: c_ulong) -> c_int {
    let s = unsafe { &mut *(w as *mut Sink) };
    let b = unsafe { std::slice::from_raw_parts(from as *const u8, len as usize) };
    let old = b.len().min(s.known.len() - s.seen);
    if b[..old] != s.known[s.seen..s.seen + old] { return 0 }
    s.seen += old;
    s.out.extend_from_slice(&b[old..]);
    1
}

#[derive(Clone, Copy)]
/// `base`: yazı çizgisi, `size`: sayfadaki punto.
struct Letter { code: u32, fix: bool, l: f64, r: f64, t: f64, b: f64, gap: bool, base: f64, size: f64 }
/// Metnin her harfini sayfadaki yeriyle eşler; eşleşmeyen ya da soldan sağa gitmeyen satırda sonuç yoktur.
fn edges(text: &str, letters: &[Letter], left: f64, right: f64) -> Option<Vec<f64>> {
    let (mut out, mut i, mut end) = (vec![], 0, left);
    for c in text.chars() {
        if !blank(c) {
            let at = letters.get(i)?;
            i += 1;
            let code = if at.fix { 0x69 } else { at.code };
            if code != c as u32 || at.l < end - 3.0 { return None }
            out.push((at.l - left).max(0.0));
            end = at.r;
        } else { out.push(end - left) }
        if c.len_utf16() > 1 { out.push(*out.last().unwrap()) }
    }
    if i != letters.len() { return None }
    out.push(end.max(right) - left);
    Some(out)
}

/// Tipteki noktalı "i" ve (bakıldıysa) adı yazılmamış öteki harfler.
type Unnamed = (Option<Dotted>, Option<Option<Rc<Drawn>>>);
pub struct Belge { pub m: &'static Api, pub doc: H, pub form: H, _info: Box<FormInfo>, file: Box<Source>, added: Cell<usize>, password: String, dots: RefCell<HashMap<(usize, String, usize), Unnamed>>, shuffled: RefCell<HashSet<H>>,
    /// Grupların (Form XObject) içinde değişenler: çıkarılan nesnede boş, yeri değişende nesne, gruptan sayfaya dönüşüm ve grubun sırası.
    pub grouped: RefCell<Vec<(H, Option<(H, [f64; 6], usize)>)>>, pub(crate) details: OnceCell<Rc<crate::form::Details>>, pub(crate) calcs: RefCell<Option<(usize, Rc<Vec<crate::form::Known>>)>> }
impl Drop for Belge {
    fn drop(&mut self) { unsafe { if !self.form.is_null() { (self.m.FPDFDOC_ExitFormFillEnvironment)(self.form) } (self.m.FPDF_CloseDocument)(self.doc) } }
}
/// Tek boş sayfalı belge.
pub const EMPTY: &[u8] = b"%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
impl Belge {
    pub fn open(m: &'static Api, data: Arc<Vec<u8>>, password: &str) -> R<Belge> {
        let bad = |m: &str| Err(PdfError { code: Kind::Invalid, message: m.into() });
        let Ok(len) = c_ulong::try_from(data.len()) else { return fail("Bu dosya için yeterli bellek yok.") };
        let mut file = Box::new(Source { access: FileAccess { len, get: get_block, param: null_mut() }, data, read: Cell::new(0) });
        file.access.param = &*file as *const Source as H;
        let pw = CString::new(password).unwrap_or_default();
        unsafe {
            let doc = (m.FPDF_LoadCustomDocument)(&mut file.access, pw.as_ptr());
            if doc.is_null() {
                return match (m.FPDF_GetLastError)() {
                    4 => Err(PdfError { code: Kind::Password, message: "Bu PDF parolayla korunuyor.".into() }),
                    5 => bad("Bu PDF desteklenmeyen bir şifreleme kullanıyor."),
                    _ => bad("Dosya geçerli bir PDF değil ya da onarılamayacak kadar hasarlı.")
                }
            }
            let mut info = FormInfo::new();
            let form = (m.FPDFDOC_InitFormFillEnvironment)(doc, &mut *info);
            Ok(Belge { m, doc, form, _info: info, file, added: Cell::new(0), password: password.into(), dots: RefCell::default(), shuffled: RefCell::default(), grouped: RefCell::default(), details: OnceCell::new(), calcs: RefCell::new(None) })
        }
    }
    pub fn password(&self) -> &str { &self.password }
    pub fn source(&self) -> &Arc<Vec<u8>> { &self.file.data }
    /// Belge kapanana dek bellekte kalan veri: okunan görüntüler ve eklenenler.
    pub fn held(&self) -> usize { self.file.read.get() + self.added.get() }

    /// PDFium'un "önce boyutu sor, sonra doldur" düzenindeki UTF-16 metinleri.
    pub fn read16(&self, call: impl Fn(*mut u16, c_ulong) -> c_ulong) -> String {
        let n = call(null_mut(), 0) as usize;
        if n <= 2 { return String::new() }
        let mut b = vec![0u16; n.div_ceil(2)];
        call(b.as_mut_ptr(), n as c_ulong);
        from16(&b[..n / 2 - 1])
    }
    pub fn with_page<T>(&self, index: usize, f: impl FnOnce(H) -> R<T>) -> R<T> {
        let m = self.m;
        let page = unsafe { (m.FPDF_LoadPage)(self.doc, index as c_int) };
        if page.is_null() { return fail(format!("{}. sayfa okunamadı.", index + 1)) }
        if !self.form.is_null() { unsafe { (m.FORM_OnAfterLoadPage)(page, self.form) } }
        let r = f(page);
        self.shuffled.borrow_mut().remove(&page);
        self.grouped.borrow_mut().clear();
        unsafe { if !self.form.is_null() { (m.FORM_OnBeforeClosePage)(page, self.form) } (m.FPDF_ClosePage)(page) }
        r
    }
    pub fn with_text<T>(&self, index: usize, f: impl FnOnce(H, H) -> R<T>) -> R<T> {
        self.with_page(index, |page| {
            let tp = unsafe { (self.m.FPDFText_LoadPage)(page) };
            if tp.is_null() { return fail("Sayfanın metni okunamadı.") }
            let r = f(page, tp);
            unsafe { (self.m.FPDFText_ClosePage)(tp) };
            r
        })
    }
    /// Yazı tipinde adı yazılmamış noktalı "i" varsa yeri.
    pub fn dotted(&self, font: H) -> Option<Dotted> { self.unnamed(font, false).0 }
    /// Yazı tipindeki, adı yazılmamış öteki harfler.
    pub fn drawn(&self, font: H) -> Option<Rc<Drawn>> { self.unnamed(font, true).1.flatten() }
    fn unnamed(&self, font: H, full: bool) -> Unnamed {
        let m = self.m;
        unsafe {
            let mut size = 0;
            if (m.FPDFFont_GetIsEmbedded)(font) != 1 || (m.FPDFFont_GetFontData)(font, null_mut(), 0, &mut size) == 0 || size < 100 { return (None, None) }
            // Tipin adresi sayfa kapanınca başka tipe verilebildiği için adına ve boyuna da bakılır.
            let key = (font as usize, self.font_name(font), size);
            let old = self.dots.borrow().get(&key).cloned();
            if let Some(v) = &old && (!full || v.1.is_some()) { return v.clone() }
            let mut data = vec![0u8; size];
            let ok = (m.FPDFFont_GetFontData)(font, data.as_mut_ptr(), size, &mut size) != 0;
            let dot = match &old { Some(v) => v.0, None => if ok { onar::read_dotted(&data) } else { None } };
            let v = (dot, full.then(|| if ok { onar::read_drawn(self, font, &data, dot).map(Rc::new) } else { None }));
            self.dots.borrow_mut().insert(key, v.clone());
            v
        }
    }
    pub fn font_name(&self, font: H) -> String { let mut b = [0u8; 256]; let k = unsafe { (self.m.FPDFFont_GetBaseFontName)(font, b.as_mut_ptr(), 256) }.clamp(1, 256) - 1; String::from_utf8_lossy(&b[..k]).into_owned() }

    /// Bu PDFium, araya konan nesneyi sayfanın sonuna eklenen ayrı bir akışa yazar; kaydedilince sıra bozulur. Araya nesne konmuş sayfada `commit` hepsini kendi sırasıyla yeniden dizer.
    pub fn insert_at(&self, page: H, obj: H, index: usize) -> bool {
        if (index as i64) < unsafe { (self.m.FPDFPage_CountObjects)(page) } as i64 { self.shuffled.borrow_mut().insert(page); }
        unsafe { (self.m.FPDFPage_InsertObjectAtIndex)(page, obj, index) != 0 }
    }
    pub fn commit(&self, page: H) -> R<()> {
        let m = self.m;
        self.release(page)?;
        unsafe {
            if self.shuffled.borrow_mut().remove(&page) {
                let list: Vec<H> = (0..(m.FPDFPage_CountObjects)(page)).map(|k| (m.FPDFPage_GetObject)(page, k)).collect();
                // Eski akışlar boşalsın diye hepsi önce çıkarılır.
                for &o in &list { (m.FPDFPage_RemoveObject)(page, o); }
                for &o in &list { m.forget_stream(o); (m.FPDFPage_InsertObject)(page, o) }
            }
            if (m.FPDFPage_GenerateContent)(page) == 0 { return fail("Sayfa güncellenemedi.") }
        }
        Ok(())
    }
    /// PDFium bir grubu (Form XObject) ancak içinden nesne çıkınca yeniden yazar; yalnızca yeri değişen nesne kaydedilmezdi. Öyle bir grubun bir nesnesi, olduğu yerde grubun hemen üstüne çıkarılır.
    fn release(&self, page: H) -> R<()> {
        let m = self.m;
        let list = std::mem::take(&mut *self.grouped.borrow_mut());
        let mut done: Vec<H> = list.iter().filter(|x| x.1.is_none()).map(|x| x.0).collect();
        for (form, _) in &list {
            if done.contains(form) { continue }
            done.push(*form);
            let own = || list.iter().rev().filter(|x| x.0 == *form).filter_map(|x| x.1);
            let Some((o, [a, b, c, d, e, f], top)) = own().find(|x| self.kind(x.0) == crate::icerik::TEXT).or_else(|| own().next()) else { continue };
            unsafe {
                if (m.FPDFFormObj_RemoveObject)(*form, o) == 0 { return fail("Sayfa güncellenemedi.") }
                (m.FPDFPageObj_Transform)(o, a, b, c, d, e, f);
                (m.FPDFPageObj_TransformClipPath)(o, a, b, c, d, e, f);
            }
            if top + 1 < self.objects(page).len() { self.insert_at(page, o, top + 1); } else { unsafe { (m.FPDFPage_InsertObject)(page, o) } }
        }
        Ok(())
    }
    /// Belgeye eklenen, kapanana dek bellekte kalan bayt sayısı.
    pub fn count_added(&self, n: usize) { self.added.set(self.added.get() + n) }

    pub fn page_count(&self) -> usize { unsafe { (self.m.FPDF_GetPageCount)(self.doc) }.max(0) as usize }
    fn meta(&self, key: &str) -> String { let k = CString::new(key).unwrap(); self.read16(|b, n| unsafe { (self.m.FPDF_GetMetaText)(self.doc, k.as_ptr(), b, n) }) }
    pub fn encrypted(&self) -> bool { unsafe { (self.m.EPDF_IsEncrypted)(self.doc) != 0 } }
    pub fn is_owner(&self) -> bool { unsafe { (self.m.EPDF_IsOwnerUnlocked)(self.doc) != 0 } }
    /// Atılmış imzalar; imzalanmayı bekleyen boş kutular sayılmaz.
    fn signed_fields(&self) -> Vec<H> {
        let m = self.m;
        (0..unsafe { (m.FPDF_GetSignatureCount)(self.doc) }).map(|i| unsafe { (m.FPDF_GetSignatureObject)(self.doc, i) })
            .filter(|&s| unsafe { (m.FPDFSignatureObj_GetByteRange)(s, null_mut(), 0) > 0 || (m.FPDFSignatureObj_GetContents)(s, null_mut(), 0) > 0 }).collect()
    }
    pub fn signature_count(&self) -> i32 { self.signed_fields().len() as i32 }
    pub fn sizes(&self) -> Vec<PageSize> {
        (0..self.page_count()).map(|i| {
            let mut s = [0f32; 2];
            let ok = unsafe { (self.m.FPDF_GetPageSizeByIndexF)(self.doc, i as c_int, s.as_mut_ptr()) } != 0;
            if ok && s[0] > 0.0 && s[1] > 0.0 { PageSize { width: s[0] as f64, height: s[1] as f64 } } else { PageSize { width: 595.0, height: 842.0 } }
        }).collect()
    }
    pub fn info(&self) -> DocInfo {
        DocInfo { pages: self.sizes(), title: self.meta("Title"), signatures: self.signature_count(), encrypted: self.encrypted(), attachments: self.attachments(), outline: outline(self.bookmarks()) }
    }
    pub fn properties(&self) -> Properties {
        let mut v = 0;
        if unsafe { (self.m.FPDF_GetFileVersion)(self.doc, &mut v) } == 0 { v = 0 }
        let p = unsafe { (self.m.FPDF_GetDocPermissions)(self.doc) };
        Properties {
            title: self.meta("Title"), author: self.meta("Author"), subject: self.meta("Subject"), keywords: self.meta("Keywords"), creator: self.meta("Creator"), producer: self.meta("Producer"),
            created: pdf_date(&self.meta("CreationDate")), modified: pdf_date(&self.meta("ModDate")),
            version: if v != 0 { format!("{}.{}", v / 10, v % 10) } else { String::new() }, tagged: unsafe { (self.m.FPDFCatalog_IsTagged)(self.doc) } != 0,
            allowed: self.encrypted().then_some(Allowed { print: p & 4 != 0, change: p & 8 != 0, copy: p & 16 != 0, note: p & 32 != 0 })
        }
    }

    pub fn size_of(&self, page: H) -> (f64, f64) { unsafe { ((self.m.FPDF_GetPageWidthF)(page) as f64, (self.m.FPDF_GetPageHeightF)(page) as f64) } }
    /// `crisp`: yazılar ekranın alt noktalarıyla (LCD) çizilir; taranmış sayfa iki kat noktayla çizilip küçültülür.
    pub fn render(&self, index: usize, scale: f64, o: View) -> R<Bitmap> { self.render_with(index, scale, o, |_| ()) }
    /// `before`: çizimden önce sayfada yapılacak geçici değişiklik.
    pub fn render_with(&self, index: usize, scale: f64, o: View, before: impl FnOnce(H)) -> R<Bitmap> {
        let mut data: Vec<u8> = vec![];
        let (width, height, fold) = self.paint(index, scale, o, before, |w, h| { let n = w as usize * h as usize * 4; if data.try_reserve_exact(n).is_ok() { data.as_mut_ptr() } else { null_mut() } })?;
        // `paint` bütün noktaları boyadı.
        unsafe { data.set_len(width as usize * height as usize * 4 * (fold * fold) as usize) }
        if fold == 2 { data = halve(&data, width as usize, height as usize) } else if o.crisp { data.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255) }
        Ok(Bitmap { width, height, data })
    }
    /// Sayfayı `at`in verdiği belleğe çizer; en, boy ve kat döner.
    pub fn paint(&self, index: usize, scale: f64, o: View, before: impl FnOnce(H), at: impl FnOnce(c_int, c_int) -> *mut u8) -> R<(c_int, c_int, c_int)> {
        let m = self.m;
        self.with_page(index, |page| {
            before(page);
            let (pw, ph) = self.size_of(page);
            let s = scale.min((MAX_PIXELS / (pw * ph).max(1.0)).sqrt());
            let (w, h) = (round(pw * s).max(1.0), round(ph * s).max(1.0));
            let fold = if o.crisp && s < 2.5 && w * h * 4.0 <= MAX_PIXELS && self.scanned(page, pw * ph).is_some_and(|d| d == 0.0 || s < d * 0.7) { 2 } else { 1 };
            let lcd = o.crisp && fold == 1;
            let (w, h) = (w as c_int, h as c_int);
            let (width, height) = (w * fold, h * fold);
            unsafe {
                let to = at(width, height);
                // 3: dördüncü baytı kullanılmayan, 4: saydamlıklı nokta.
                let bmp = if to.is_null() { to as H } else { (m.FPDFBitmap_CreateEx)(width, height, if lcd { 3 } else { 4 }, to, width * 4) };
                if bmp.is_null() { return fail("Sayfa görüntüsü için bellek yetersiz.") }
                (m.FPDFBitmap_FillRect)(bmp, 0, 0, width, height, 0xffff_ffff);
                let flags = 0x10 | !o.bare as c_int | if o.printing { 0x800 } else { 0 } | if lcd { 2 } else { 0 };
                (m.FPDF_RenderPageBitmap)(bmp, page, 0, 0, width, height, 0, flags);
                if !self.form.is_null() && !o.bare { (m.FPDF_FFLDraw)(self.form, bmp, page, 0, 0, width, height, 0, flags) }
                (m.FPDFBitmap_Destroy)(bmp);
                Ok((w, h, fold))
            }
        })
    }
    /// Sayfanın çoğunu tek bir resim kaplıyorsa onun sıklığı (nokta başına görüntü noktası; bilinmiyorsa 0). Ekrandan pek sık olmayan resmi iki kat çizmek netlik katmaz, süreyi ikiye katlar.
    fn scanned(&self, page: H, area: f64) -> Option<f64> {
        let m = self.m;
        unsafe {
            (0..(m.FPDFPage_CountObjects)(page).min(40)).find_map(|i| {
                let o = (m.FPDFPage_GetObject)(page, i);
                if (m.FPDFPageObj_GetType)(o) != 3 { return None }
                let (mut l, mut b, mut r, mut t) = (0f32, 0f32, 0f32, 0f32);
                if (m.FPDFPageObj_GetBounds)(o, &mut l, &mut b, &mut r, &mut t) == 0 { return None }
                let space = (r as f64 - l as f64) * (t as f64 - b as f64);
                if space <= area * 0.5 { return None }
                let (mut w, mut h) = (0u32, 0u32);
                Some(if (m.FPDFImageObj_GetImagePixelSize)(o, &mut w, &mut h) != 0 { (w as f64 * h as f64 / space).sqrt() } else { 0.0 })
            })
        }
    }

    pub fn text(&self, index: usize) -> R<Vec<TextRun>> {
        // `own`: harflerinin aralığı, `glued`: ayrı yazılmış harflerden birleşti.
        struct Piece { rect: Rect, l: f64, t: f64, r: f64, b: f64, own: Option<(usize, usize)>, glued: bool }
        let m = self.m;
        self.with_text(index, |page, tp| {
            let letters = self.letters(tp);
            // Sağdan sola satırlar bütün satır olarak, okunuş sırasıyla verilir.
            let mut back = self.back_runs(page, tp);
            // Bazı programlar bir sözcüğü birkaç parçada yazar; bitişik parçalar tek satır parçası sayılır.
            let mut pieces: Vec<Piece> = vec![];
            // Harfin ortası dikdörtgenin içinde mi.
            let inside = |c: &Letter, [l, t, r, b]: [f64; 4]| { let (x, y) = ((c.l + c.r) / 2.0, (c.b + c.t) / 2.0); x >= l - 0.5 && x <= r + 0.5 && y >= b - c.t + c.b && y <= t + c.t - c.b };
            let mut seen = 0;
            self.each_rect(page, tp, 0, -1, |rect, [l, t, r, b]| {
                let h = t - b;
                // Tarayıcıların bastığı PDF'te her harf ayrı yazılır, araları da yuvarlanır: aynı satırda önceki harfin hemen ardından gelen, parçayı sürdürür.
                let first = (seen..letters.len().min(seen + 50)).find(|&i| { let c = &letters[i]; let half = (c.t - c.b) / 2.0; inside(c, [l, t, r, b]) && (b - half..=t + half).contains(&((c.b + c.t) / 2.0)) });
                let follows = first.is_some_and(|i| i > 0 && { let (p, c) = (&letters[i - 1], &letters[i]); let (e, d) = (c.size, c.l - p.r); d > -0.3 * e && d < if c.gap { 0.45 } else { 0.2 } * e && (c.base - p.base).abs() < 0.05 * e && (e - p.size).abs() < 0.05 * e });
                if let Some(i) = first { seen = i + 1; while seen < letters.len() && inside(&letters[seen], [l, t, r, b]) { seen += 1 } }
                if follows { while pieces.last().is_some_and(|p| p.own.is_none()) { pieces.pop(); } } // ayrı yazılmış boşluk
                if let Some(p) = pieces.last_mut() && l > p.l && (follows || l - p.r < h * 0.12 && l - p.r > -h * 0.6 && t.min(p.t) - b.max(p.b) > 0.7 * h.max(p.t - p.b)) {
                    let (x, y) = (p.rect.x.min(rect.x), p.rect.y.min(rect.y));
                    p.rect = Rect { x, y, w: (p.rect.x + p.rect.w).max(rect.x + rect.w) - x, h: (p.rect.y + p.rect.h).max(rect.y + rect.h) - y };
                    p.own = match (p.own, first) { (Some((a, _)), Some(_)) => Some((a, seen)), (a, None) => a, (None, Some(i)) => Some((i, seen)) }; p.glued |= follows; p.r = p.r.max(r); p.t = p.t.max(t); p.b = p.b.min(b);
                } else { pieces.push(Piece { rect, l, t, r, b, own: first.map(|i| (i, seen)), glued: false }) }
            });
            let turned = unsafe { (m.FPDFPage_GetRotation)(page) } != 0;
            let (mut runs, mut next) = (vec![], 0);
            for Piece { rect, l, t, r, b, own, glued } in pieces {
                let (mx, my) = (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
                if let Some((_, own_runs)) = back.iter_mut().find(|(q, _)| q.iter().any(|q| mx >= q.x - 0.5 && mx <= q.x + q.w + 0.5 && my >= q.y && my <= q.y + q.h)) {
                    runs.append(own_runs);
                    if let Some((_, z)) = own { next = next.max(z) }
                    continue
                }
                if let (true, Some((a, z))) = (glued, own) {
                    let own = &letters[a..z];
                    // PDFium yuvarlanmış aralığı da boşluk sayabilir; gerçek boşluk puntonun onda birinden geniştir.
                    let text: String = own.iter().enumerate().flat_map(|(i, c)| [(i > 0 && c.gap && c.l - own[i - 1].r > 0.1 * c.size).then_some(' '), if c.fix { Some('i') } else { char::from_u32(c.code) }]).flatten().collect();
                    let edges = if turned { None } else { edges(&text, own, l, r) };
                    (next, _) = (z, runs.push(TextRun { rect, text, edges }));
                    continue
                }
                // Satırlar sayfadaki harf sırasıyla gelir; her satır kendi harflerini kaldığı yerden toplar.
                let within = |c: &Letter| inside(c, [l, t, r, b]);
                let mut from = next;
                while from < letters.len() && from < next + 50 && !within(&letters[from]) { from += 1 }
                let start = from;
                while from < letters.len() && within(&letters[from]) { from += 1 }
                let own = &letters[start..from];
                if !own.is_empty() { next = from }
                let n = unsafe { (m.FPDFText_GetBoundedText)(tp, l, t, r, b, null_mut(), 0) };
                if n <= 0 { continue }
                let mut buf = vec![0u16; n as usize + 1];
                let got = unsafe { (m.FPDFText_GetBoundedText)(tp, l, t, r, b, buf.as_mut_ptr(), n + 1) }.max(0) as usize;
                let mut s = String::new();
                for c in from16(&buf[..got.min(buf.len())]).chars() { if matches!(c, '\0' | '\r' | '\n') { if !s.ends_with('\u{1}') { s.push('\u{1}') } } else { s.push(c) } }
                let text = onar::mend(s.replace('\u{1}', " "), &own.iter().map(|c| (c.code, c.fix)).collect::<Vec<_>>());
                if text.chars().all(blank) { continue }
                let edges = if turned { None } else { edges(&text, own, l, r) };
                runs.push(TextRun { rect, text, edges });
            }
            Ok(runs)
        })
    }
    /// Sağdan sola harfli satırların yerleri ve seçilebilir parçaları.
    fn back_runs(&self, page: H, tp: H) -> Vec<(Vec<Rect>, Vec<TextRun>)> {
        let y = yon::lines(self, page, tp);
        y.lines.iter().map(|l| y.parts(l).into_iter().map(|(rect, t)| (rect, TextRun { rect, text: t.into_iter().map(|(_, c)| c).collect(), edges: None })).unzip()).collect()
    }
    /// Harfin numarası. PDFium büyük numaralı harfi (𝐸, 😀) iki yarım verir: ilki bütün harfi taşır, ikincisi boş döner.
    pub fn letter_code(&self, tp: H, i: c_int) -> Option<u32> {
        let at = |i: c_int| if i < 0 { 0 } else { unsafe { (self.m.FPDFText_GetUnicode)(tp, i) } };
        let (high, low) = (|c: u32| (0xd800..0xdc00).contains(&c), |c: u32| (0xdc00..0xe000).contains(&c));
        let c = at(i);
        if low(c) && high(at(i - 1)) { return None }
        Some(if high(c) && low(at(i + 1)) { 0x10000 + ((c - 0xd800) << 10) + at(i + 1) - 0xdc00 } else { c })
    }
    fn letters(&self, tp: H) -> Vec<Letter> {
        let m = self.m;
        let fix = onar::mended(self, tp);
        let (mut out, mut gap) = (vec![], true);
        unsafe {
            for i in 0..(m.FPDFText_CountChars)(tp) {
                let Some(code) = self.letter_code(tp, i) else { continue };
                if code <= 32 { gap = true; continue }
                let mut v = [0f32; 4];
                if (m.FPDFText_GetLooseCharBox)(tp, i, v.as_mut_ptr()) == 0 { continue }
                let [l, t, r, b] = v.map(f64::from);
                let (mut x, mut y, mut mx) = (0.0, 0.0, [0f32; 6]);
                (m.FPDFText_GetCharOrigin)(tp, i, &mut x, &mut y);
                (m.FPDFText_GetMatrix)(tp, i, mx.as_mut_ptr().cast());
                let size = (m.FPDFText_GetFontSize)(tp, i).abs() * f64::from(mx[2].hypot(mx[3]));
                out.push(Letter { code, fix: fix.contains(&i), l, r, t: t.max(b), b: t.min(b), gap, base: y, size });
                gap = false;
            }
        }
        out
    }
    /// Sayfanın harfleri okunuş sırasıyla ve her birinin PDFium'daki sırası; her harf dizide tek birim tutar.
    pub fn chars(&self, page: H, tp: H) -> (Vec<u16>, Vec<c_int>) {
        let fix = onar::mended(self, tp);
        let plain: Vec<u16> = (0..unsafe { (self.m.FPDFText_CountChars)(tp) }).map(|i| { let c = if fix.contains(&i) { 0x69 } else { unsafe { (self.m.FPDFText_GetUnicode)(tp, i) } }; if c > 0 && c <= 0xffff { c as u16 } else { 32 } }).collect();
        let y = yon::lines(self, page, tp);
        if y.lines.is_empty() { let n = plain.len() as c_int; return (plain, (0..n).collect()) }
        let (mut out, mut ids) = (vec![], vec![]);
        for (i, seat) in y.order(plain.len() as c_int) {
            let Some(h) = seat else { out.push(plain[i as usize]); ids.push(i); continue };
            let Some(l) = y.lines.iter().find(|l| l[0].id == h.id) else { continue };
            for (_, t) in y.parts(l) { for (id, c) in t { out.push(if (c as u32) <= 0xffff { c as u16 } else { 32 }); ids.push(id) } out.push(32); ids.push(i) }
        }
        (out, ids)
    }
    /// Görünen her harf ve yeri; boşluklar yoktur.
    pub fn char_boxes(&self, index: usize) -> R<Vec<CharBox>> {
        self.with_text(index, |page, tp| Ok(self.letters(tp).iter().map(|l| CharBox { rect: self.to_seen(page, l.l, l.t, l.r, l.b), c: char::from_u32(l.code).unwrap_or('\u{fffd}').to_string(), gap: l.gap }).collect()))
    }

    /// `from` ve `count` sayfa aralığıdır; uzun belge parça parça aranır ki arada çizim yapılabilsin.
    pub fn search(&self, query: &str, o: Option<FindOptions>, max: usize, from: usize, count: usize) -> Vec<SearchHit> {
        let m = self.m;
        let max = max.min(MAX_HITS.max(max));
        let mut hits: Vec<SearchHit> = vec![];
        if query.chars().all(blank) { return hits }
        let q = utf16(query);
        for i in from..self.page_count().min(from.saturating_add(count)) {
            if hits.len() >= max { break }
            // Tek bir hasarlı sayfa aramanın geri kalanını durdurmamalı.
            let _ = self.with_text(i, |page, tp| {
                let rects_of = |a: c_int, n: c_int| { let mut r = vec![]; self.each_rect(page, tp, a, n, |x, _| r.push(x)); r };
                let (text, ids) = self.chars(page, tp);
                if o.is_some() || !onar::mended(self, tp).is_empty() || ids.iter().enumerate().any(|(i, id)| i as c_int != *id) {
                    let o = o.unwrap_or(FindOptions { accents: true, ..Default::default() });
                    for found in ara::find_all(&text, query, &o, max - hits.len()) {
                        hits.push(SearchHit { page: i, rects: found.iter().flat_map(|&(a, b)| {
                            let mut own = ids[a..b].to_vec();
                            own.sort_unstable(); own.dedup();
                            own.chunk_by(|a, b| b - a == 1).flat_map(|c| rects_of(c[0], c.len() as c_int)).collect::<Vec<_>>()
                        }).collect() });
                    }
                    return Ok(())
                }
                unsafe {
                    let find = (m.FPDFText_FindStart)(tp, q.as_ptr(), 0, 0);
                    while hits.len() < max && (m.FPDFText_FindNext)(find) != 0 { hits.push(SearchHit { page: i, rects: rects_of((m.FPDFText_GetSchResultIndex)(find), (m.FPDFText_GetSchCount)(find)) }) }
                    (m.FPDFText_FindClose)(find);
                }
                Ok(())
            });
        }
        hits
    }

    /// Sayfa noktasını, sol üst köşe kökenli ve döndürme uygulanmış birime çevirir.
    fn seen(&self, page: H, w: c_int, h: c_int, x: f64, y: f64) -> (f64, f64) {
        let (mut a, mut b) = (0, 0);
        unsafe { (self.m.FPDF_PageToDevice)(page, 0, 0, w, h, 0, x, y, &mut a, &mut b) };
        (a as f64 / 20.0, b as f64 / 20.0)
    }
    pub fn to_seen(&self, page: H, l: f64, t: f64, r: f64, b: f64) -> Rect {
        let (w, h) = self.size_of(page);
        let (w, h) = (round(w * 20.0) as c_int, round(h * 20.0) as c_int);
        let ((x1, y1), (x2, y2)) = (self.seen(page, w, h, l, t), self.seen(page, w, h, r, b));
        Rect { x: x1.min(x2), y: y1.min(y2), w: (x2 - x1).abs(), h: (y2 - y1).abs() }
    }
    fn each_rect(&self, page: H, tp: H, start: c_int, count: c_int, mut f: impl FnMut(Rect, [f64; 4])) {
        for i in 0..unsafe { (self.m.FPDFText_CountRects)(tp, start, count) } {
            let (mut l, mut t, mut r, mut b) = (0.0, 0.0, 0.0, 0.0);
            if unsafe { (self.m.FPDFText_GetRect)(tp, i, &mut l, &mut t, &mut r, &mut b) } == 0 { continue }
            f(self.to_seen(page, l, t, r, b), [l, t, r, b]);
        }
    }
    /// Bütçe, kendine dönen (hasarlı) yer imi zincirlerini de sonlandırır.
    pub fn bookmarks(&self) -> Vec<YerImi> { self.marks_in(null_mut(), 0, &mut 5000) }
    fn marks_in(&self, parent: H, depth: usize, left: &mut i32) -> Vec<YerImi> {
        let m = self.m;
        let mut items = vec![];
        if depth > 12 { return items }
        unsafe {
            let mut b = (m.FPDFBookmark_GetFirstChild)(self.doc, parent);
            while !b.is_null() && *left > 0 {
                *left -= 1;
                let dest = (m.FPDFBookmark_GetDest)(self.doc, b);
                let title = self.read16(|p, n| (m.FPDFBookmark_GetTitle)(b, p, n));
                items.push(YerImi { title: if title.is_empty() { "Adsız".into() } else { title }, to: self.target(dest), heading: dest.is_null(), children: self.marks_in(b, depth + 1, left) });
                b = (m.FPDFBookmark_GetNextSibling)(self.doc, b);
            }
        }
        items
    }

    fn target(&self, dest: H) -> Option<Hedef> {
        if dest.is_null() { return None }
        let m = self.m;
        unsafe {
            let page = usize::try_from((m.FPDFDest_GetDestPageIndex)(self.doc, dest)).ok()?;
            let (mut n, mut v) = (0, [0f32; 4]);
            let view = (m.FPDFDest_GetView)(dest, &mut n, v.as_mut_ptr());
            if (2..=8).contains(&view) { return Some(Hedef { page, view, nums: v[..(n as usize).min(4)].iter().copied().map(Some).collect() }) }
            let (mut has, mut at) = ([0; 3], [0f32; 3]);
            let ([a, b, c], [x, y, z]) = (&mut has, &mut at);
            (m.FPDFDest_GetLocationInPage)(dest, a, b, c, x, y, z);
            Some(Hedef { page, view: 1, nums: (0..3).map(|i| (has[i] != 0).then_some(at[i])).collect() })
        }
    }
    /// Yer imlerini belgedekilerin sonuna ekler.
    pub fn add_bookmarks(&self, list: &[YerImi]) -> R<()> {
        fn put<'a>(d: &Belge, parent: H, list: &'a [YerImi], out: &mut Vec<(H, &'a Hedef)>) -> R<()> {
            for i in list {
                let b = unsafe { (d.m.EPDFBookmark_AppendChild)(d.doc, parent, utf16(&i.title).as_ptr()) };
                if b.is_null() { return fail("Yer imi eklenemedi.") }
                out.extend(i.to.as_ref().map(|t| (b, t)));
                put(d, b, &i.children, out)?;
            }
            Ok(())
        }
        let (m, mut made) = (self.m, vec![]);
        put(self, null_mut(), list, &mut made)?;
        // Sayfa açmak pahalıdır; her sayfa bir kez açılır.
        made.sort_by_key(|x| x.1.page);
        made.chunk_by(|a, b| a.1.page == b.1.page).try_for_each(|l| self.with_page(l[0].1.page, |p| l.iter().try_for_each(|(b, t)| unsafe {
            let (n, has) = (|i: usize| t.nums.get(i).copied().flatten().unwrap_or(0.0), |i: usize| t.nums.get(i).copied().flatten().is_some() as c_int);
            let dest = if t.view == 1 { (m.EPDFDest_CreateXYZ)(p, has(0), n(0), has(1), n(1), has(2), n(2)) } else { (m.EPDFDest_CreateView)(p, t.view, [n(0), n(1), n(2), n(3)].as_ptr(), t.nums.len() as c_ulong) };
            if dest.is_null() || (m.EPDFBookmark_SetDest)(self.doc, *b, dest) == 0 { fail("Yer imi eklenemedi.") } else { Ok(()) }
        })))
    }

    // --- ekler. Anahtar: "d:<sıra>" belge eki, "p:<sayfa>:<sıra>" sayfaya iliştirilmiş ek.

    fn attachments(&self) -> Vec<Attachment> {
        (0..unsafe { (self.m.FPDFDoc_GetAttachmentCount)(self.doc) }).filter_map(|i| { let a = unsafe { (self.m.FPDFDoc_GetAttachment)(self.doc, i) }; (!a.is_null()).then(|| self.describe(a, format!("d:{i}"), None)) }).collect()
    }
    /// Sayfa yüklenmez: yüklemek, taranmış sayfanın görüntüsünü belge kapanana dek bellekte tutar.
    pub fn page_attachments(&self, from: usize, count: usize) -> Vec<Attachment> {
        let m = self.m;
        let mut list = vec![];
        for i in from..self.page_count().min(from.saturating_add(count)) {
            unsafe {
                for j in 0..(m.EPDFPage_GetAnnotCountRaw)(self.doc, i as c_int) {
                    let annot = (m.EPDFPage_GetAnnotRaw)(self.doc, i as c_int, j);
                    if annot.is_null() { continue }
                    if (m.FPDFAnnot_GetSubtype)(annot) == 17 { let a = (m.FPDFAnnot_GetFileAttachment)(annot); if !a.is_null() { list.push(self.describe(a, format!("p:{i}:{j}"), Some(i))) } }
                    (m.FPDFPage_CloseAnnot)(annot);
                }
            }
        }
        list
    }
    fn describe(&self, a: H, key: String, page: Option<usize>) -> Attachment {
        let mut size = 0;
        unsafe { (self.m.FPDFAttachment_GetFile)(a, null_mut(), 0, &mut size) };
        let name = self.read16(|b, n| unsafe { (self.m.FPDFAttachment_GetName)(a, b, n) });
        Attachment { key, name: if name.is_empty() { "Adsız ek".into() } else { name }, size: size as usize, page }
    }
    pub fn attachment(&self, key: &str) -> R<Vec<u8>> {
        let mut p = key.split(':');
        let (kind, a, b) = (p.next(), p.next().and_then(|x| x.parse::<usize>().ok()), p.next().and_then(|x| x.parse::<usize>().ok()));
        match (kind, a, b) {
            (Some("d"), Some(a), _) => self.attachment_bytes(unsafe { (self.m.FPDFDoc_GetAttachment)(self.doc, a as c_int) }),
            (Some("p"), Some(a), Some(b)) => self.with_page(a, |page| {
                let annot = unsafe { (self.m.FPDFPage_GetAnnot)(page, b as c_int) };
                if annot.is_null() { return fail("Ek bulunamadı.") }
                let r = self.attachment_bytes(unsafe { (self.m.FPDFAnnot_GetFileAttachment)(annot) });
                unsafe { (self.m.FPDFPage_CloseAnnot)(annot) };
                r
            }),
            _ => fail("Ek bulunamadı.")
        }
    }
    fn attachment_bytes(&self, a: H) -> R<Vec<u8>> {
        if a.is_null() { return fail("Ek bulunamadı.") }
        let mut n = 0;
        unsafe { (self.m.FPDFAttachment_GetFile)(a, null_mut(), 0, &mut n) };
        let mut out = vec![0; n as usize];
        if n > 0 && unsafe { (self.m.FPDFAttachment_GetFile)(a, out.as_mut_ptr(), n, &mut n) } == 0 { return fail("Ek okunamadı.") }
        Ok(out)
    }
    pub fn signatures(&self) -> Vec<RawSignature> {
        let m = self.m;
        let bytes = |call: &dyn Fn(*mut u8, c_ulong) -> c_ulong| { let n = call(null_mut(), 0); let mut b = vec![0u8; n as usize]; if n > 0 { call(b.as_mut_ptr(), n); } b };
        let ascii = |b: Vec<u8>| { let s: String = b.into_iter().map(char::from).collect(); s.trim_end_matches('\0').to_string() };
        self.signed_fields().into_iter().map(|s| unsafe {
            let n = (m.FPDFSignatureObj_GetByteRange)(s, null_mut(), 0);
            let mut byte_range = vec![0; n as usize];
            if n > 0 { (m.FPDFSignatureObj_GetByteRange)(s, byte_range.as_mut_ptr(), n); }
            RawSignature {
                byte_range, contents: Bytes(bytes(&|p, l| (m.FPDFSignatureObj_GetContents)(s, p, l))), sub_filter: ascii(bytes(&|p, l| (m.FPDFSignatureObj_GetSubFilter)(s, p, l))),
                reason: self.read16(|p, l| (m.FPDFSignatureObj_GetReason)(s, p, l)), time: ascii(bytes(&|p, l| (m.FPDFSignatureObj_GetTime)(s, p, l))), doc_mdp: (m.FPDFSignatureObj_GetDocMDPPermission)(s)
            }
        }).collect()
    }

    // --- sayfa işleri

    pub fn valid(&self, pages: &[usize]) -> R<()> { let n = self.page_count(); if pages.iter().all(|&i| i < n) { Ok(()) } else { fail("Sayfa bulunamadı.") } }
    pub fn rotate(&self, pages: &[usize], right: bool) -> R<()> {
        self.valid(pages)?;
        for &i in pages { self.with_page(i, |p| { unsafe { (self.m.FPDFPage_SetRotation)(p, ((self.m.FPDFPage_GetRotation)(p) + if right { 1 } else { 3 }) % 4) }; Ok(()) })? }
        Ok(())
    }
    pub fn delete(&self, pages: &[usize]) -> R<()> {
        let mut p = pages.to_vec();
        p.sort_unstable_by(|a, b| b.cmp(a));
        p.dedup();
        if p.is_empty() { return fail("Sayfa bulunamadı.") }
        self.valid(&p)?;
        if p.len() >= self.page_count() { return fail("Belgede en az bir sayfa kalmalı.") }
        for i in p { unsafe { (self.m.FPDFPage_Delete)(self.doc, i as c_int) } }
        Ok(())
    }
    pub fn move_page(&self, from: usize, to: usize) -> R<()> {
        self.valid(&[from, to])?;
        if unsafe { (self.m.FPDF_MovePages)(self.doc, &(from as c_int), 1, to as c_int) } == 0 { return fail("Sayfa taşınamadı.") }
        Ok(())
    }
    pub fn insert(&self, at: usize, bytes: Vec<u8>) -> R<()> { self.insert_from(at, &Belge::open(self.m, Arc::new(bytes), "")?) }
    pub fn insert_from(&self, at: usize, other: &Belge) -> R<()> {
        if unsafe { (self.m.FPDF_ImportPagesByIndex)(self.doc, other.doc, null(), 0, at.min(self.page_count()) as c_int) } == 0 { return fail("Sayfalar eklenemedi.") }
        Ok(())
    }
    pub fn attach(&self, name: &str, bytes: &[u8]) -> R<()> {
        let a = unsafe { (self.m.FPDFDoc_AddAttachment)(self.doc, utf16(name).as_ptr()) };
        if a.is_null() { return fail("Bu adla bir ek zaten var.") }
        self.set_file(a, bytes)
    }
    pub fn set_file(&self, a: H, bytes: &[u8]) -> R<()> {
        if unsafe { (self.m.FPDFAttachment_SetFile)(a, self.doc, bytes.as_ptr(), bytes.len() as c_ulong) } == 0 { return fail("Dosya eklenemedi.") }
        Ok(())
    }
    pub fn detach(&self, key: &str) -> R<()> {
        match key.strip_prefix("d:").and_then(|i| i.parse::<c_int>().ok()) { Some(i) if unsafe { (self.m.FPDFDoc_DeleteAttachment)(self.doc, i) } != 0 => Ok(()), _ => fail("Ek silinemedi.") }
    }
    /// PNG'yi, ekranda görünen dikdörtgene sayfa içeriği olarak yerleştirir; döndürülmüş sayfada da düz durur.
    pub fn stamp(&self, index: usize, r: Rect, png: &[u8]) -> R<()> {
        let m = self.m;
        self.valid(&[index])?;
        self.with_page(index, |page| unsafe {
            let obj = (m.FPDFPageObj_NewImageObj)(self.doc);
            self.added.set(self.added.get() + png.len());
            if (m.EPDFImageObj_SetPng)(null_mut(), 0, obj, png.as_ptr(), png.len()) == 0 { return fail("İmza görüntüsü eklenemedi.") }
            let (w, h) = self.size_of(page);
            let (w, h) = (round(w * 100.0) as c_int, round(h * 100.0) as c_int);
            let at = |x: f64, y: f64| { let (mut a, mut b) = (0.0, 0.0); (m.FPDF_DeviceToPage)(page, 0, 0, w, h, 0, round(x * 100.0) as c_int, round(y * 100.0) as c_int, &mut a, &mut b); (a, b) };
            let (o, a, b) = (at(r.x, r.y + r.h), at(r.x + r.w, r.y + r.h), at(r.x, r.y));
            (m.FPDFImageObj_SetMatrix)(obj, a.0 - o.0, a.1 - o.1, b.0 - o.0, b.1 - o.1, o.0, o.1);
            (m.FPDFPage_InsertObject)(page, obj);
            if (m.FPDFPage_GenerateContent)(page) == 0 { return fail("İmza görüntüsü eklenemedi.") }
            Ok(())
        })
    }

    /// Parolayı ve izinleri kayıt sırasında uygulanacak şekilde ayarlar; boş `owner` korumayı kaldırır.
    pub fn protect(&self, user: &str, owner: &str, allowed: u32) -> R<Vec<u8>> {
        let (u, o) = (CString::new(user).unwrap_or_default(), CString::new(owner).unwrap_or_default());
        unsafe {
            if owner.is_empty() { if self.encrypted() && (self.m.EPDF_RemoveEncryption)(self.doc) == 0 { return fail("Parola kaldırılamadı.") } }
            else if (self.m.EPDF_SetEncryption)(self.doc, u.as_ptr(), o.as_ptr(), allowed as c_ulong) == 0 { return fail("Parola konulamadı.") }
        }
        self.save(false)
    }
    /// Artımlı kaydın baştan sona okuduğu dosya bellekte kalmaz, sayımdan düşülür; tam kayıtta açılan nesneler kalır.
    fn collect(&self, flag: c_ulong, known: &[u8]) -> Option<Vec<u8>> {
        let read = self.file.read.get();
        let mut out = Self::write_doc(self.m, self.doc, flag, known, if known.is_empty() { self.file.data.len() + self.added.get() + (1 << 20) } else { 0 });
        if let Some(o) = &mut out && o.len() < o.capacity() / 2 { o.shrink_to_fit() }
        if flag == 1 { self.file.read.set(read) }
        out
    }
    fn write_doc(m: &Api, doc: H, flag: c_ulong, known: &[u8], room: usize) -> Option<Vec<u8>> {
        let mut s = Sink { write: FileWrite { version: 1, write: write_block }, known, seen: 0, out: Vec::with_capacity(room) };
        let ok = unsafe { (m.FPDF_SaveAsCopy)(doc, &mut s as *mut Sink as *mut FileWrite, flag) } != 0;
        (ok && s.seen == known.len()).then_some(s.out)
    }
    /// Seçilen sayfalardan yeni belge.
    pub fn cut(&self, pages: &[usize]) -> R<Vec<u8>> { self.cut_with(pages, &[]) }
    /// `marks`: yeni belgeye konacak yer imleri; sayfa numaraları yeni belgeye göredir.
    pub fn cut_with(&self, pages: &[usize], marks: &[YerImi]) -> R<Vec<u8>> {
        let m = self.m;
        let list: Vec<c_int> = pages.iter().map(|p| *p as c_int).collect();
        unsafe {
            // Boş belgeden başlanır: PDFium'un kendi açtığı belge, bilgisine "PDFium" yazar.
            let d = Belge::open(m, Arc::new(EMPTY.to_vec()), "")?;
            if (m.FPDF_ImportPagesByIndex)(d.doc, self.doc, list.as_ptr(), list.len() as c_ulong, 1) == 0 { return fail("Sayfalar ayrılamadı.") }
            (m.FPDFPage_Delete)(d.doc, 0);
            d.add_bookmarks(marks)?;
            d.save(false)
        }
    }
    /// Bir kâğıda birden çok sayfa yerleştirir.
    pub fn nup(&self, w: f64, h: f64, across: usize, down: usize) -> R<Vec<u8>> {
        let m = self.m;
        unsafe {
            let doc = (m.FPDF_ImportNPagesToOne)(self.doc, w as f32, h as f32, across, down);
            if doc.is_null() { return fail("Sayfalar yerleştirilemedi.") }
            let out = Self::write_doc(m, doc, 2, &[], 0);
            (m.FPDF_CloseDocument)(doc);
            out.map_or_else(|| fail("PDF oluşturulamadı."), Ok)
        }
    }
    /// Artımlı kayıt özgün baytlara dokunmaz (imzalar korunur); tam kayıt silinen içeriği dosyadan atar.
    pub fn save(&self, incremental: bool) -> R<Vec<u8>> { self.collect(if incremental { 1 } else { 2 }, &[]).map_or_else(|| fail("PDF oluşturulamadı."), Ok) }
    /// Artımlı kaydın yalnızca özgün baytlardan sonrası; özgün baytlar olduğu gibi yazılmadıysa boş.
    pub fn save_tail(&self) -> Option<Vec<u8>> { self.collect(1, &self.file.data) }
}
fn outline(l: Vec<YerImi>) -> Vec<OutlineItem> { l.into_iter().map(|i| OutlineItem { title: i.title, page: i.to.map(|t| t.page as i32), children: outline(i.children) }).collect() }
/// Hedefi kalan yer imleri; `to`, eski sayfanın yeni numarasıdır. Hedefi gidenin altındakiler bir üst düzeye çıkar.
pub fn keep_bookmarks(list: &[YerImi], to: &impl Fn(usize) -> Option<usize>) -> Vec<YerImi> {
    let mut out = vec![];
    for i in list {
        let children = keep_bookmarks(&i.children, to);
        let at = i.to.as_ref().and_then(|t| Some(Hedef { page: to(t.page)?, ..t.clone() }));
        if at.is_some() || i.heading && !children.is_empty() { out.push(YerImi { title: i.title.clone(), to: at, heading: i.heading, children }) } else { out.extend(children) }
    }
    out
}
/// Görüntüyü yarı boya indirir; her nokta dört komşusunun ortalamasıdır.
fn halve(from: &[u8], w: usize, h: usize) -> Vec<u8> {
    let line = w * 8;
    let mut to = vec![255; w * h * 4];
    for y in 0..h { for x in 0..w { let (i, o) = (y * 2 * line + x * 8, (y * w + x) * 4); for c in 0..3 { to[o + c] = ((from[i + c] as u32 + from[i + 4 + c] as u32 + from[i + line + c] as u32 + from[i + line + 4 + c] as u32 + 2) >> 2) as u8 } } }
    to
}
#[cfg(test)]
mod tests {
    use super::{Hedef, YerImi, keep_bookmarks, pdf_date};
    #[test] fn bookmarks_follow_their_pages() {
        let mark = |t: &str, p: Option<usize>, children| YerImi { title: t.into(), to: p.map(|page| Hedef { page, view: 1, nums: vec![None, Some(700.0), None] }), heading: p.is_none(), children };
        let all = [mark("Bölüm 1", Some(0), vec![mark("1.1", Some(1), vec![]), mark("1.2", Some(3), vec![])]), mark("Ekler", None, vec![mark("Ek", Some(3), vec![])]), mark("Boş", None, vec![])];
        // 2. ve 4. sayfalar kalınca: silinen bölümün alt başlıkları üste çıkar, hedefsiz başlık altındakiyle durur.
        assert_eq!(keep_bookmarks(&all, &|p| [1, 3].iter().position(|x| *x == p)), [mark("1.1", Some(0), vec![]), mark("1.2", Some(1), vec![]), mark("Ekler", None, vec![mark("Ek", Some(1), vec![])])]);
        assert!(keep_bookmarks(&all, &|_| None).is_empty());
    }
    #[test] fn dates_with_zones_and_missing_parts() {
        assert_eq!(pdf_date("D:20261224153000+03'00'"), Some(1_798_115_400_000));
        assert_eq!(pdf_date("20261224123000Z"), Some(1_798_115_400_000));
        assert_eq!(pdf_date("D:20261324"), None);
        assert_eq!(pdf_date("dün"), None);
    }
}
