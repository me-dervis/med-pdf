//! Notlar: vurgu, çizim, metin, damga, ataç. Koordinatlar ekranda görünen sayfanın sol üst köşesine göredir.
use crate::belge::{Belge, R, Rect, fail, round, utf16};
use crate::form::{self, Field};
use crate::icerik;
use crate::pdfium::H;
use crate::sekil::{self, Drawn, Point, around, corners};
use crate::tel::{Edit, File, NewNote, Shape};
use crate::yaz::{self, Color, PAPER, Part, TextLook};
use serde::Serialize;
use std::collections::BTreeSet;
use std::ffi::{CStr, c_int, c_ulong};

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Highlight, Underline, Strikeout, Ink, Comment, Text, Stamp, Shape, Caret, File, Tick }
fn kind_of(t: c_int) -> Option<Kind> { Some(match t { 1 => Kind::Comment, 3 => Kind::Text, 4..=8 => Kind::Shape, 9 => Kind::Highlight, 10 | 11 => Kind::Underline, 12 => Kind::Strikeout, 13 => Kind::Stamp, 14 => Kind::Caret, 15 => Kind::Ink, 17 => Kind::File, _ => return None }) }
/// Sayfadaki not. `index` yalnızca okunduğu sürümde geçerlidir.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Note { pub index: i32, pub kind: Kind, pub rect: Rect, pub text: String, pub author: String, pub time: String, pub editable: bool, pub movable: bool, pub reply_to: Option<i32> }
#[derive(Serialize, Default)]
pub struct Marks { pub notes: Vec<Note>, pub fields: Vec<Field> }
#[derive(Serialize)]
pub struct NoteItem { #[serde(flatten)] pub note: Note, pub page: usize }

pub const WIDGET: c_int = 20;
const INK: c_int = 15;
const OPEN_ARROW: c_int = 4;
const PRINT: c_int = 4;
const HIDDEN: c_int = 2 | 32;
const GROUP: c_int = 2;
const OWN: &str = "medpdf-";
/// Form işaretleri dosyada damga türündendir; adlarından tanınır.
const TICK: &str = "medpdf-isaret-";
const CLIP: f64 = 18.0;

/// Görünen koordinat ile PDF koordinatı arasında çevirir.
pub struct Space<'a> { d: &'a Belge, page: H, w: c_int, h: c_int }
fn boxed(a: Point, b: Point) -> Rect { Rect { x: a[0].min(b[0]), y: a[1].min(b[1]), w: (a[0] - b[0]).abs(), h: (a[1] - b[1]).abs() } }
impl<'a> Space<'a> {
    pub fn new(d: &'a Belge, page: H) -> Self { let (w, h) = d.size_of(page); Space { d, page, w: round(w * 100.0) as c_int, h: round(h * 100.0) as c_int } }
    pub fn to_page(&self, x: f64, y: f64) -> Point { let (mut a, mut b) = (0.0, 0.0); unsafe { (self.d.m.FPDF_DeviceToPage)(self.page, 0, 0, self.w, self.h, 0, round(x * 100.0) as c_int, round(y * 100.0) as c_int, &mut a, &mut b) }; [a, b] }
    fn point(&self, x: f64, y: f64) -> Point { let (mut a, mut b) = (0, 0); unsafe { (self.d.m.FPDF_PageToDevice)(self.page, 0, 0, self.w, self.h, 0, x, y, &mut a, &mut b) }; [a as f64 / 100.0, b as f64 / 100.0] }
    pub fn to_view(&self, r: Rect) -> Rect { boxed(self.point(r.x, r.y), self.point(r.x + r.w, r.y + r.h)) }
    pub fn from_view(&self, r: Rect) -> Rect { boxed(self.to_page(r.x, r.y), self.to_page(r.x + r.w, r.y + r.h)) }
}
fn f32s(p: impl IntoIterator<Item = Point>) -> Vec<f32> { p.into_iter().flatten().map(|v| v as f32).collect() }
fn points(v: &[f32]) -> Vec<Point> { v.chunks_exact(2).map(|c| [c[0] as f64, c[1] as f64]).collect() }
fn yes(ok: c_int, message: &str) -> R<()> { if ok != 0 { Ok(()) } else { fail(message) } }

impl Belge {
    pub fn rotation(&self, page: H) -> i32 { unsafe { (self.m.FPDFPage_GetRotation)(page) * 90 } }
    fn turn_of(&self, page: usize) -> R<i32> { self.with_page(page, |p| Ok(self.rotation(p))) }
    pub fn with_annot<T>(&self, page: H, index: i32, f: impl FnOnce(H) -> R<T>) -> R<T> {
        let a = unsafe { (self.m.FPDFPage_GetAnnot)(page, index) };
        if a.is_null() { return fail("Bu öge belgede bulunamadı.") }
        let r = f(a);
        unsafe { (self.m.FPDFPage_CloseAnnot)(a) };
        r
    }
    /// PDFium dikdörtgeni sol, üst, sağ, alt sırasıyla ister.
    fn set_rect(&self, a: H, r: Rect) -> bool { let v = [r.x, r.y + r.h, r.x + r.w, r.y].map(|v| v as f32); unsafe { (self.m.FPDFAnnot_SetRect)(a, v.as_ptr()) != 0 } }
    pub fn get_rect(&self, a: H) -> Rect { let mut v = [0f32; 4]; unsafe { (self.m.FPDFAnnot_GetRect)(a, v.as_mut_ptr()) }; let [l, t, r, b] = v.map(f64::from); boxed([l, t], [r, b]) }
    fn get_string(&self, a: H, key: &CStr) -> String { self.read16(|b, n| unsafe { (self.m.FPDFAnnot_GetStringValue)(a, key.as_ptr(), b, n) }) }
    fn set_string(&self, a: H, key: &CStr, v: &str) -> bool { unsafe { (self.m.FPDFAnnot_SetStringValue)(a, key.as_ptr(), utf16(v).as_ptr()) != 0 } }
    fn color(&self, a: H) -> Option<Color> { let [mut r, mut g, mut b] = [0; 3]; (unsafe { (self.m.EPDFAnnot_GetColor)(a, 0, &mut r, &mut g, &mut b) } != 0).then_some([r, g, b]) }
    fn set_color(&self, a: H, c: Color) { unsafe { (self.m.EPDFAnnot_SetColor)(a, 0, c[0], c[1], c[2]) }; }
    /// Notun bağlı olduğu öteki notun sırası.
    fn linked(&self, page: H, a: H, key: &CStr) -> Option<i32> {
        unsafe {
            let other = (self.m.FPDFAnnot_GetLinkedAnnot)(a, key.as_ptr());
            if other.is_null() { return None }
            let i = (self.m.FPDFPage_GetAnnotIndex)(page, other);
            (self.m.FPDFPage_CloseAnnot)(other);
            (i >= 0).then_some(i)
        }
    }
    fn text_style(&self, a: H) -> (f64, Color) {
        let (mut f, mut s, mut c) = (0, 0f32, [0u32; 3]);
        let [r, g, b] = &mut c;
        if unsafe { (self.m.EPDFAnnot_GetDefaultAppearance)(a, &mut f, &mut s, r, g, b) } == 0 { return (12.0, [0; 3]) }
        (if s != 0.0 { s as f64 } else { 12.0 }, c)
    }

    // --- okuma

    /// Notlar ve form alanları; `maxLength` üst kayıtta duruyorsa bakılmaz (bkz. `marks`).
    pub fn raw_marks(&self, index: usize) -> R<Marks> {
        let m = self.m;
        self.with_page(index, |page| {
            let mut out = Marks::default();
            let at = Space::new(self, page);
            for i in 0..unsafe { (m.FPDFPage_GetAnnotCount)(page) } {
                let _ = self.with_annot(page, i, |a| unsafe {
                    let t = (m.FPDFAnnot_GetSubtype)(a);
                    let kind = kind_of(t);
                    let reply = if kind.is_some() && (m.EPDFAnnot_GetReplyType)(a) != GROUP { self.linked(page, a, c"IRT") } else { None };
                    // Yanıtlar sayfada görünmez ama notun altında okunur.
                    if (m.FPDFAnnot_GetFlags)(a) & HIDDEN != 0 && reply.is_none() { return Ok(()) }
                    let rect = at.to_view(self.get_rect(a));
                    if t == WIDGET { out.fields.extend(form::field(self, a, i, rect)) }
                    else if let Some(k) = kind { let mut n = self.note(a, i, k, rect); if reply.is_some() { n.reply_to = reply; n.movable = false } out.notes.push(n) }
                    Ok(())
                });
            }
            Ok(out)
        })
    }
    pub fn marks(&self, index: usize) -> R<Marks> {
        let mut m = self.raw_marks(index)?;
        // Sınır, alanın sayfadaki parçasında değil üst kaydında duruyorsa PDFium onu veremez; o zaman dosyadan okunur.
        for f in m.fields.iter_mut().filter(|f| f.kind == form::Kind::Text && f.max_length.is_none()) { f.max_length = form::details(self).limits.get(&f.name).copied() }
        Ok(m)
    }
    pub fn notes(&self, from: usize, count: usize) -> R<Vec<NoteItem>> {
        let mut out = vec![];
        for page in from..self.page_count().min(from.saturating_add(count)) { out.extend(self.raw_marks(page)?.notes.into_iter().map(|note| NoteItem { note, page })) }
        Ok(out)
    }
    fn note(&self, a: H, index: i32, kind: Kind, rect: Rect) -> Note {
        let name = self.get_string(a, c"NM");
        let kind = if kind == Kind::Stamp && name.starts_with(TICK) { Kind::Tick } else { kind };
        let fixed = matches!(kind, Kind::Stamp | Kind::Tick | Kind::File);
        Note {
            index, kind, rect, reply_to: None, text: self.get_string(a, c"Contents").replace("\r\n", "\n").replace('\r', "\n"), author: self.get_string(a, c"T"), time: self.get_string(a, c"M"),
            // Başka programın metin kutusunun biçimi korunamaz; yalnızca kendi yazdıklarımız yeniden çizilir.
            editable: if kind == Kind::Text { name.starts_with(OWN) } else { !fixed }, movable: matches!(kind, Kind::Comment | Kind::Text) || fixed
        }
    }
    fn find_note(&self, page: usize, index: i32) -> R<Option<Note>> { self.valid(&[page])?; Ok(self.raw_marks(page)?.notes.into_iter().find(|n| n.index == index)) }

    // --- yazma

    pub fn set_look(&self, a: H, pdf: Vec<u8>) -> R<()> {
        let src = Belge::open(self.m, pdf.into(), "")?;
        yes(unsafe { (self.m.EPDFAnnot_SetAppearanceFromPage)(a, src.doc, 0) }, "Görünüm oluşturulamadı.")
    }
    /// Metin kutusunun yerini, varsa okunu ve kutunun ok içindeki payını yazar.
    fn set_text_look(&self, a: H, at: &Space, l: Look) -> R<()> {
        let outer = at.from_view(l.rect);
        self.set_rect(a, outer);
        if let Some(TextLook { w, h, area, line: Some(line) }) = l.text {
            let (x, y) = (l.rect.x - area.x, l.rect.y - area.y);
            let inner = at.from_view(Rect { x, y, w, h });
            let v = f32s(line.map(|[u, v]| at.to_page(x + u, y + v)));
            let pad = [inner.x - outer.x, outer.y + outer.h - inner.y - inner.h, outer.x + outer.w - inner.x - inner.w, inner.y - outer.y].map(|v| v.max(0.0) as f32);
            unsafe { (self.m.EPDFAnnot_SetCalloutLine)(a, v.as_ptr(), 2); (self.m.EPDFAnnot_SetRectangleDifferences)(a, pad[0], pad[1], pad[2], pad[3]); }
        }
        self.set_look(a, l.pdf)
    }
    fn sign(&self, a: H, author: &str, name: &str) {
        if !author.is_empty() { self.set_string(a, c"T", author); }
        self.set_string(a, c"NM", &format!("{name}{}", uuid()));
        self.set_string(a, c"M", &today());
        unsafe { (self.m.FPDFAnnot_SetFlags)(a, PRINT) };
    }
    pub fn add_notes(&self, list: &[NewNote], author: &str) -> R<()> {
        self.valid(&list.iter().map(|n| n.page).collect::<Vec<_>>())?;
        for n in list {
            let Shape::Replace { rects, text } = &n.shape else { self.add_note(n, author)?; continue };
            let Some(end) = rects.last() else { return fail("Değiştirilecek yazı seçilmemiş.") };
            let main = self.add_note(&NewNote { shape: Shape::Caret { x: end.x + end.w, y: end.y, h: end.h, text: text.clone() }, ..n.clone() }, author)?;
            let strike = self.add_note(&NewNote { shape: Shape::Strikeout { rects: rects.clone() }, ..n.clone() }, author)?;
            self.with_page(n.page, |p| self.with_annot(p, main, |m| self.with_annot(p, strike, |s| unsafe {
                (self.m.EPDFAnnot_SetIntent)(m, c"Replace".as_ptr());
                (self.m.EPDFAnnot_SetIntent)(s, c"StrikeOutTextEdit".as_ptr());
                yes((self.m.EPDFAnnot_SetLinkedAnnot)(s, c"IRT".as_ptr(), m), "Not eklenemedi.")?;
                yes((self.m.EPDFAnnot_SetReplyType)(s, GROUP), "Not eklenemedi.")
            })))?;
        }
        Ok(())
    }
    /// Eklenen notun sayfadaki sırasını döndürür.
    fn add_note(&self, n: &NewNote, author: &str) -> R<i32> {
        let m = self.m;
        let own = look_of(n, self.turn_of(n.page)?)?;
        let code = match &n.shape {
            Shape::Comment { .. } => 1, Shape::Text { .. } => 3, Shape::Line { .. } | Shape::Arrow { .. } => 4, Shape::Rect { .. } => 5, Shape::Oval { .. } => 6, Shape::Polygon { .. } | Shape::Cloud { .. } => 7, Shape::Polyline { .. } => 8,
            Shape::Highlight { .. } => 9, Shape::Underline { .. } => 10, Shape::Strikeout { .. } => 12, Shape::Caret { .. } => 14, Shape::Ink { .. } => INK, Shape::Replace { .. } => return fail("Not eklenemedi."), _ => 13
        };
        self.with_page(n.page, |page| {
            let at = Space::new(self, page);
            let a = unsafe { (m.EPDFPage_CreateAnnot)(page, code) };
            if a.is_null() { return fail("Not eklenemedi.") }
            let map = |p: &[Point]| f32s(p.iter().map(|q| at.to_page(q[0], q[1])));
            let r = (|| unsafe {
                let mut text: Option<&str> = None;
                match &n.shape {
                    Shape::Ink { width, .. } | Shape::Line { width, .. } | Shape::Arrow { width, .. } | Shape::Polygon { width, .. } | Shape::Polyline { width, .. } | Shape::Cloud { width, .. } | Shape::Ring { width, .. } | Shape::Rect { width, .. } | Shape::Oval { width, .. } => { (m.EPDFAnnot_SetBorderStyle)(a, 1, *width as f32); }
                    _ => {}
                }
                match &n.shape {
                    Shape::Highlight { rects } | Shape::Underline { rects } | Shape::Strikeout { rects } => {
                        let mut pts = vec![];
                        for r in rects {
                            // Dörtgen, yazının okunduğu yöne göre sol üst, sağ üst, sol alt, sağ alt sırasıyla verilir.
                            let q = [at.to_page(r.x, r.y), at.to_page(r.x + r.w, r.y), at.to_page(r.x, r.y + r.h), at.to_page(r.x + r.w, r.y + r.h)];
                            pts.extend(q);
                            (m.FPDFAnnot_AppendAttachmentPoints)(a, f32s(q).as_ptr());
                        }
                        self.set_rect(a, around(&pts, 0.0));
                    }
                    Shape::Ink { strokes, width } => {
                        for s in strokes { let v = map(s); (m.FPDFAnnot_AddInkStroke)(a, v.as_ptr(), s.len()); }
                        self.set_rect(a, at.from_view(around(&strokes.concat(), *width)));
                    }
                    Shape::Line { from, to, width, text: t } => { let v = map(&[*from, *to]); (m.EPDFAnnot_SetLine)(a, v.as_ptr(), v.as_ptr().add(2)); self.set_rect(a, at.from_view(around(&[*from, *to], *width))); text = t.as_deref() }
                    Shape::Arrow { from, to, text: t, .. } => { let v = map(&[*from, *to]); (m.EPDFAnnot_SetLine)(a, v.as_ptr(), v.as_ptr().add(2)); (m.EPDFAnnot_SetLineEndings)(a, 0, OPEN_ARROW); text = t.as_deref() }
                    Shape::Polygon { points, text: t, .. } | Shape::Polyline { points, text: t, .. } | Shape::Cloud { points, text: t, .. } => {
                        (m.EPDFAnnot_SetVertices)(a, map(points).as_ptr(), points.len() as c_ulong);
                        if matches!(n.shape, Shape::Cloud { .. }) { (m.EPDFAnnot_SetBorderEffect)(a, 1.0); (m.EPDFAnnot_SetIntent)(a, c"PolygonCloud".as_ptr()); }
                        text = t.as_deref()
                    }
                    Shape::Rect { rect, .. } | Shape::Oval { rect, .. } => { self.set_rect(a, at.from_view(*rect)); }
                    Shape::Comment { x, y, text: t } => { self.set_rect(a, at.from_view(Rect { x: *x, y: *y, w: 20.0, h: 20.0 })); text = Some(t) }
                    Shape::Text { size, boxed, tip, text: t, .. } => {
                        (m.EPDFAnnot_SetDefaultAppearance)(a, 4, *size as f32, n.color[0], n.color[1], n.color[2]);
                        if *boxed || tip.is_some() { self.set_color(a, PAPER); (m.EPDFAnnot_SetBorderStyle)(a, 1, 1.0); }
                        if tip.is_some() { (m.EPDFAnnot_SetIntent)(a, c"FreeTextCallout".as_ptr()); (m.EPDFAnnot_SetLineEndings)(a, OPEN_ARROW, OPEN_ARROW); }
                        text = Some(t)
                    }
                    Shape::Caret { text: t, .. } | Shape::Stamp { text: t, .. } => text = Some(t),
                    _ => {}
                }
                if code != 3 { self.set_color(a, n.color) }
                if let Some(t) = text { self.set_string(a, c"Contents", t); }
                self.sign(a, author, if code == 13 && !matches!(n.shape, Shape::Stamp { .. }) { TICK } else { OWN });
                match own { Some(l) => self.set_text_look(a, &at, l)?, None => yes((m.EPDFAnnot_GenerateAppearance)(a), "Not eklenemedi.")? }
                Ok((m.FPDFPage_GetAnnotIndex)(page, a))
            })();
            unsafe { (m.FPDFPage_CloseAnnot)(a) };
            r
        })
    }
    /// Dosyayı sayfada bir ataç simgesi olarak iliştirir.
    fn attach_note(&self, page: usize, x: f64, y: f64, color: Color, author: &str, file: &Option<File>) -> R<()> {
        let m = self.m;
        let Some(file) = file else { return fail("Dosya seçilmedi.") };
        self.valid(&[page])?;
        let rect = Rect { x, y, w: CLIP, h: CLIP };
        let parts = [Part { d: sekil::path(Drawn::Ring, &corners(rect), 1.0), color, pen: Some(1.0), fill: Some(PAPER) }, Part { d: sekil::path(Drawn::Clip, &corners(Rect { x: x + 2.0, y: y + 2.0, w: CLIP - 4.0, h: CLIP - 4.0 }), 1.3), color, pen: Some(1.3), fill: None }];
        let pdf = yaz::drawing(rect, &parts, self.turn_of(page)?)?;
        self.with_page(page, |p| {
            let a = unsafe { (m.EPDFPage_CreateAnnot)(p, 17) };
            if a.is_null() { return fail("Dosya eklenemedi.") }
            let r = (|| {
                let f = unsafe { (m.FPDFAnnot_AddFileAttachment)(a, utf16(&file.name).as_ptr()) };
                if f.is_null() { return fail("Dosya eklenemedi.") }
                self.set_file(f, &file.bytes.0)?;
                self.set_color(a, color);
                self.set_string(a, c"Contents", &file.name);
                self.sign(a, author, OWN);
                self.set_text_look(a, &Space::new(self, p), Look { rect, pdf, text: None })
            })();
            unsafe { (m.FPDFPage_CloseAnnot)(a) };
            r
        })
    }

    // --- silgi

    fn ink_path(&self, a: H, i: c_ulong) -> Vec<Point> { unsafe { let n = (self.m.FPDFAnnot_GetInkListPath)(a, i, std::ptr::null_mut(), 0); let mut v = vec![0f32; n as usize * 2]; if n > 0 { (self.m.FPDFAnnot_GetInkListPath)(a, i, v.as_mut_ptr(), n); } points(&v) } }
    /// Silginin değdiği parçaları çizimden çıkarır; geriye bir şey kalmazsa notu siler.
    fn erase(&self, page: usize, paths: &[Vec<Point>], radius: f64) -> R<()> {
        let m = self.m;
        self.valid(&[page])?;
        self.with_page(page, |page| {
            let at = Space::new(self, page);
            let rubber: Vec<Vec<Point>> = paths.iter().filter(|p| !p.is_empty()).map(|p| p.iter().map(|q| at.to_page(q[0], q[1])).collect()).collect();
            let touched = |q: &Point| rubber.iter().any(|p| p.iter().enumerate().any(|(i, a)| {
                let b = p.get(i + 1).unwrap_or(a);
                let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
                let len = dx * dx + dy * dy;
                let t = (((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / if len != 0.0 { len } else { 1.0 }).clamp(0.0, 1.0);
                (q[0] - a[0] - dx * t).hypot(q[1] - a[1] - dy * t) <= radius
            }));
            let mut hits = 0;
            for i in (0..unsafe { (m.FPDFPage_GetAnnotCount)(page) }).rev() {
                let empty = self.with_annot(page, i, |a| unsafe {
                    if (m.FPDFAnnot_GetSubtype)(a) != INK || (m.FPDFAnnot_GetFlags)(a) & HIDDEN != 0 { return Ok(false) }
                    let (mut hit, mut kept) = (false, vec![]);
                    for s in 0..(m.FPDFAnnot_GetInkListCount)(a) {
                        let stroke = self.ink_path(a, s);
                        let mut fine = vec![];
                        for (j, p) in stroke.iter().enumerate() {
                            let Some(q) = stroke.get(j + 1) else { fine.push(*p); continue };
                            let n = ((q[0] - p[0]).hypot(q[1] - p[1]) / 1.2).ceil().max(1.0);
                            for k in 0..n as usize { let t = k as f64; fine.push([p[0] + (q[0] - p[0]) * t / n, p[1] + (q[1] - p[1]) * t / n]) }
                        }
                        if !fine.iter().any(&touched) { kept.push(stroke); continue }
                        hit = true;
                        kept.extend(fine.split(&touched).filter(|r| r.len() > 1).map(<[Point]>::to_vec));
                    }
                    if !hit { return Ok(false) }
                    hits += 1;
                    if kept.is_empty() { return Ok(true) }
                    let mut width = 0f32;
                    (m.EPDFAnnot_GetBorderStyle)(a, &mut width);
                    (m.FPDFAnnot_RemoveInkList)(a);
                    for s in &kept { (m.FPDFAnnot_AddInkStroke)(a, f32s(s.iter().copied()).as_ptr(), s.len()); }
                    self.set_rect(a, around(&kept.concat(), if width != 0.0 { width as f64 } else { 1.0 }));
                    self.set_string(a, c"M", &today());
                    yes((m.EPDFAnnot_GenerateAppearance)(a), "Çizim silinemedi.")?;
                    Ok(false)
                })?;
                if empty { self.drop_note(page, i)? }
            }
            if hits == 0 { return fail("Silgi yalnızca serbest çizimleri siler; burada çizim yok.") }
            Ok(())
        })
    }
    fn callout(&self, a: H) -> Vec<Point> { unsafe { let n = (self.m.EPDFAnnot_GetCalloutLineCount)(a); let mut v = vec![0f32; n as usize * 2]; if n > 0 { (self.m.EPDFAnnot_GetCalloutLine)(a, v.as_mut_ptr(), n); } points(&v) } }
    fn set_note_text(&self, page: usize, index: i32, text: &str) -> R<()> {
        let now = match self.find_note(page, index)? { Some(n) if n.editable => n, _ => return fail("Bu notun yazısı değiştirilemiyor.") };
        let own = if now.kind == Kind::Text {
            let n = self.with_page(page, |p| self.with_annot(p, index, |a| {
                let at = Space::new(self, p);
                let (size, color) = self.text_style(a);
                let tip = self.callout(a).first().map(|q| { let v = at.to_view(Rect { x: q[0], y: q[1], w: 0.0, h: 0.0 }); [v.x, v.y] });
                let mut b = now.rect;
                if tip.is_some() {
                    let mut v = [0f32; 4];
                    let [l, t, r, u] = &mut v;
                    unsafe { (self.m.EPDFAnnot_GetRectangleDifferences)(a, l, t, r, u) };
                    let [l, t, r, u] = v.map(f64::from);
                    let o = self.get_rect(a);
                    b = at.to_view(Rect { x: o.x + l, y: o.y + u, w: o.w - l - r, h: o.h - t - u });
                }
                let boxed = self.color(a).is_some();
                let room = self.size_of(p).0 - b.x;
                Ok(NewNote { page, color, shape: Shape::Text { x: b.x, y: b.y, width: b.w.max(room.min(if boxed { 180.0 } else { 260.0 })), text: text.into(), size, boxed, tip } })
            }))?;
            look_of(&n, self.turn_of(page)?)?
        } else { None };
        self.with_page(page, |p| self.with_annot(p, index, |a| {
            if !self.set_string(a, c"Contents", text) { return fail("Not değiştirilemedi.") }
            self.set_string(a, c"M", &today());
            own.map_or(Ok(()), |l| self.set_text_look(a, &Space::new(self, p), l))
        }))
    }
    fn move_note(&self, page: usize, index: i32, x: f64, y: f64) -> R<()> {
        let now = match self.find_note(page, index)? { Some(n) if n.movable => n, _ => return fail("Bu not taşınamıyor.") };
        self.with_page(page, |p| self.with_annot(p, index, |a| {
            let old = self.get_rect(a);
            let next = Space::new(self, p).from_view(Rect { x, y, ..now.rect });
            if !self.set_rect(a, next) { return fail("Not taşınamadı.") }
            let line = self.callout(a);
            if !line.is_empty() { let v = f32s(line.iter().map(|q| [q[0] + next.x - old.x, q[1] + next.y - old.y])); unsafe { (self.m.EPDFAnnot_SetCalloutLine)(a, v.as_ptr(), line.len() as c_ulong) }; }
            Ok(())
        }))
    }
    /// Notu, açılır penceresi ve yanıtlarıyla birlikte siler.
    fn drop_note(&self, page: H, index: i32) -> R<()> {
        let m = self.m;
        let count = unsafe { (m.FPDFPage_GetAnnotCount)(page) };
        let to = |i: i32, key: &CStr| self.with_annot(page, i, |a| Ok(self.linked(page, a, key)));
        // Tek düzeltme sayılan notlar (üstü çizilen yazı ile yerine yazılan) birlikte silinir.
        let main = if self.with_annot(page, index, |a| Ok(unsafe { (m.EPDFAnnot_GetReplyType)(a) }))? == GROUP { to(index, c"IRT")? } else { None };
        let mut gone: BTreeSet<i32> = [Some(index), main].into_iter().flatten().collect();
        let mut size = 0;
        while size != gone.len() {
            size = gone.len();
            for i in 0..count { for key in [c"IRT", c"Parent"] { if to(i, key)?.is_some_and(|k| gone.contains(&k)) { gone.insert(i); } } }
            for i in gone.clone() { gone.extend(to(i, c"Popup")?) }
        }
        for i in gone.into_iter().rev() { yes(unsafe { (m.FPDFPage_RemoveAnnot)(page, i) }, "Not silinemedi.")? }
        Ok(())
    }
    /// Yanıt, notun yerinde duran gizli bir nottur.
    fn reply(&self, page: usize, index: i32, text: &str, author: &str) -> R<()> {
        let m = self.m;
        if text.chars().all(crate::ara::blank) { return fail("Yanıt boş olamaz.") }
        if self.find_note(page, index)?.is_none() { return fail("Bu not belgede bulunamadı.") }
        self.with_page(page, |p| self.with_annot(p, index, |to| unsafe {
            let a = (m.EPDFPage_CreateAnnot)(p, 1);
            if a.is_null() { return fail("Yanıt eklenemedi.") }
            let r = self.get_rect(to);
            self.set_rect(a, Rect { x: r.x, y: r.y + r.h - 20.0, w: 20.0, h: 20.0 });
            self.set_color(a, [255, 209, 0]);
            self.set_string(a, c"Contents", text);
            self.sign(a, author, OWN);
            (m.FPDFAnnot_SetFlags)(a, PRINT | 2);
            let ok = (m.EPDFAnnot_SetLinkedAnnot)(a, c"IRT".as_ptr(), to) != 0 && (m.EPDFAnnot_SetReplyType)(a, 1) != 0 && (m.EPDFAnnot_GenerateAppearance)(a) != 0;
            (m.FPDFPage_CloseAnnot)(a);
            yes(ok as c_int, "Yanıt eklenemedi.")
        }))
    }
    /// Dışarıdan görünümsüz gelen notları çizer. Çizilemeyen not belgede kalır, öteki programlar onu gösterebilir.
    fn dress(&self) -> R<()> {
        let m = self.m;
        for p in 0..self.page_count() {
            let turn = self.turn_of(p)?;
            let bare = self.with_page(p, |page| {
                let at = Space::new(self, page);
                let mut list = vec![];
                for i in 0..unsafe { (m.FPDFPage_GetAnnotCount)(page) } {
                    self.with_annot(page, i, |a| {
                        let kind = match kind_of(unsafe { (m.FPDFAnnot_GetSubtype)(a) }) { Some(k) if k != Kind::File && unsafe { (m.FPDFAnnot_GetAP)(a, 0, std::ptr::null_mut(), 0) } <= 2 => k, _ => return Ok(()) };
                        let own = self.color(a);
                        let r = at.to_view(self.get_rect(a));
                        let text = self.get_string(a, c"Contents");
                        let (size, color) = self.text_style(a);
                        list.push((i, match kind {
                            Kind::Text => Some(NewNote { page: p, color, shape: Shape::Text { x: r.x, y: r.y, width: r.w.max(size * 2.0), text: if text.is_empty() { " ".into() } else { text }, size, boxed: own.is_some(), tip: None } }),
                            Kind::Stamp => { let s = if text.is_empty() { self.get_string(a, c"Subj") } else { text }; Some(NewNote { page: p, color: own.unwrap_or([160, 30, 30]), shape: Shape::Stamp { x: r.x, y: r.y, text: if s.is_empty() { "Damga".into() } else { s } } }) }
                            _ => None
                        }));
                        Ok(())
                    })?;
                }
                Ok(list)
            })?;
            for (i, n) in bare {
                let made = n.and_then(|n| look_of(&n, turn).ok().flatten());
                self.with_page(p, |page| self.with_annot(page, i, |a| match made { Some(l) => self.set_look(a, l.pdf), None => { unsafe { (m.EPDFAnnot_GenerateAppearance)(a) }; Ok(()) } }))?;
            }
        }
        Ok(())
    }

    pub fn edit(&self, e: &Edit) -> R<()> {
        match e {
            Edit::Notes { notes, author } => self.add_notes(notes, author),
            Edit::Reply { page, index, text, author } => self.reply(*page, *index, text, author),
            Edit::Dress => self.dress(),
            Edit::FormData { values } => { form::fill(self, values)?; form::recalculate(self) }
            Edit::NoteText { page, index, text } => self.set_note_text(*page, *index, text),
            Edit::NoteMove { page, index, x, y } => self.move_note(*page, *index, *x, *y),
            Edit::NoteDelete { page, index } => { if self.find_note(*page, *index)?.is_none() { return fail("Bu öge belgede bulunamadı.") } self.with_page(*page, |p| self.drop_note(p, *index)) }
            Edit::Erase { page, paths, radius } => self.erase(*page, paths, *radius),
            Edit::AttachNote { page, x, y, color, author, file } => self.attach_note(*page, *x, *y, *color, author, file),
            Edit::Field { page, index, value } => { form::set(self, *page, *index, value, false)?; form::recalculate(self) }
            Edit::Rotate { pages, by } => self.rotate(pages, *by == 90),
            Edit::Delete { pages } => self.delete(pages),
            Edit::Move { from, to } => self.move_page(*from, *to),
            Edit::Insert { bytes, at } => self.insert(*at, bytes.0.clone()),
            Edit::Attach { name, bytes } => self.attach(name, &bytes.0),
            Edit::Detach { key } => self.detach(key),
            Edit::Stamp { page, rect, image } => self.stamp(*page, *rect, &image.0),
            Edit::Many { edits } => edits.iter().try_for_each(|e| self.edit(e)),
            _ => icerik::content_edit(self, e)
        }
    }
}

struct Look { rect: Rect, pdf: Vec<u8>, text: Option<TextLook> }
/// Görünümü burada çizilen notlar; ötekileri PDFium kendisi çizer.
fn look_of(n: &NewNote, rotate: i32) -> R<Option<Look>> {
    let shape = |kind: Drawn, p: &[Point], pen: f64| -> R<Option<Look>> {
        let rect = around(p, if kind == Drawn::Ring { 0.0 } else { sekil::overhang(kind, pen) });
        let fill = sekil::is_filled(kind);
        Ok(Some(Look { rect, pdf: yaz::drawing(rect, &[Part { d: sekil::path(kind, p, pen), color: n.color, pen: (!fill).then_some(pen), fill: fill.then_some(n.color) }], rotate)?, text: None }))
    };
    let square = |x: f64, y: f64, s: f64| corners(Rect { x, y, w: s, h: s });
    match &n.shape {
        Shape::Text { x, y, width, text, size, boxed, tip } => {
            let frame = (*boxed || tip.is_some()).then(|| tip.map(|t| [t[0] - x, t[1] - y]));
            let (t, pdf) = yaz::text_box(text, *size, n.color, *width, rotate, frame)?;
            Ok(Some(Look { rect: Rect { x: x + t.area.x, y: y + t.area.y, ..t.area }, pdf, text: Some(t) }))
        }
        Shape::Stamp { x, y, text } => { let (w, h, pdf) = yaz::stamp(text, n.color, rotate)?; Ok(Some(Look { rect: Rect { x: *x, y: *y, w, h }, pdf, text: None })) }
        Shape::Arrow { from, to, width, .. } => shape(Drawn::Arrow, &[*from, *to], *width),
        Shape::Polygon { points, .. } | Shape::Polyline { points, .. } | Shape::Cloud { points, .. } if points.len() < 2 => fail("Not eklenemedi."),
        Shape::Polygon { points, width, .. } => shape(Drawn::Polygon, points, *width),
        Shape::Polyline { points, width, .. } => shape(Drawn::Polyline, points, *width),
        Shape::Cloud { points, width, .. } => shape(Drawn::Cloud, points, *width),
        Shape::Ring { rect, width } => shape(Drawn::Ring, &corners(*rect), *width),
        Shape::Cross { x, y, size } => shape(Drawn::Cross, &square(*x, *y, *size), size * 0.13),
        Shape::Check { x, y, size } => shape(Drawn::Check, &square(*x, *y, *size), size * 0.13),
        Shape::Dot { x, y, size } => shape(Drawn::Dot, &square(*x, *y, *size), size * 0.13),
        Shape::Caret { x, y, h, .. } => shape(Drawn::Caret, &corners(Rect { x: x - h * 0.28, y: y + h * 0.7, w: h * 0.56, h: h * 0.5 }), 0.5),
        _ => Ok(None)
    }
}
fn today() -> String { chrono::Utc::now().format("D:%Y%m%d%H%M%SZ").to_string() }
fn uuid() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("rastgele sayı");
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}
