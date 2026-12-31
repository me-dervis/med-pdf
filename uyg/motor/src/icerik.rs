//! Sayfa içeriğini değiştiren işler: katman, bağlantı, yer imi, kırpma, karartma, küçültme; satırı ve tek tek nesneleri değiştirme.
use crate::belge::{Belge, R, Rect, View, fail, round, utf16};
use crate::kutu::{self, Leaf};
use crate::not::Space;
use crate::onar::object_texts;
use crate::pdfium::H;
use crate::resim::{Resim, jpeg, light};
use crate::sekil::Point;
use crate::tel::{BookmarkEdit, Edit, Lay, LiftPage, Margins, Only, PageBox, PageLink, TextLine, Tone, WebLink};
use crate::yaz::{BOLD, Color, REGULAR, Yazi};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::f64::consts::PI;
use std::ffi::{CString, c_int, c_ulong};
use std::ptr::null_mut;

pub const TEXT: c_int = 1;
pub const PATH: c_int = 2;
pub const IMAGE: c_int = 3;
pub const FORM: c_int = 5;
const LINK: c_int = 2;
const CROP: &str = "Sayfanın sınırları okunamadı.";

/// Sayfanın kendi koordinatında dikdörtgen: sol, alt, sağ, üst.
#[derive(Clone, Copy)]
pub struct Area { pub l: f64, pub b: f64, pub r: f64, pub t: f64 }
fn to_user(at: &Space, r: Rect) -> Area { let u = at.from_view(r); Area { l: u.x, b: u.y, r: u.x + u.w, t: u.y + u.h } }
/// FS_RECTF sırası: sol, üst, sağ, alt.
fn rectf(a: Area) -> [f32; 4] { [a.l, a.t, a.r, a.b].map(|v| v as f32) }
fn cstr(s: &str) -> CString { CString::new(s.replace('\0', "")).unwrap_or_default() }
type Read4 = unsafe extern "C" fn(H, *mut f32, *mut f32, *mut f32, *mut f32) -> c_int;
type Colour = unsafe extern "C" fn(H, *mut u32, *mut u32, *mut u32, *mut u32) -> c_int;
fn four(call: Read4, o: H) -> Option<[f64; 4]> { let mut v = [0f32; 4]; let [a, b, c, d] = &mut v; (unsafe { call(o, a, b, c, d) } != 0).then(|| v.map(f64::from)) }
pub fn colour(call: Colour, o: H) -> Option<[u32; 4]> { let mut v = [0u32; 4]; let [r, g, b, a] = &mut v; (unsafe { call(o, r, g, b, a) } != 0).then_some(v) }

impl Belge {
    pub fn bounds(&self, o: H) -> Option<Area> { four(self.m.FPDFPageObj_GetBounds, o).map(|[l, b, r, t]| Area { l, b, r, t }) }
    pub fn objects(&self, page: H) -> Vec<H> { unsafe { (0..(self.m.FPDFPage_CountObjects)(page)).map(|i| (self.m.FPDFPage_GetObject)(page, i)).collect() } }
    pub fn kind(&self, o: H) -> c_int { unsafe { (self.m.FPDFPageObj_GetType)(o) } }
    pub(crate) fn mark_name(&self, o: H) -> String {
        let m = self.m;
        for i in 0..unsafe { (m.FPDFPageObj_CountMarks)(o) } {
            let (mut b, mut n) = ([0u16; 64], 0);
            if unsafe { (m.FPDFPageObjMark_GetName)((m.FPDFPageObj_GetMark)(o, i as c_ulong), b.as_mut_ptr(), 128, &mut n) } == 0 { continue }
            let name = String::from_utf16_lossy(&b[..(n as usize / 2).clamp(1, 64) - 1]);
            if name.starts_with("MEDPDF") { return name }
        }
        String::new()
    }
    /// Nesneyi sayfadan çıkarıp yok eder.
    pub fn discard(&self, page: H, o: H) -> bool { unsafe { if o.is_null() || (self.m.FPDFPage_RemoveObject)(page, o) == 0 { return false } (self.m.FPDFPageObj_Destroy)(o) } true }
    pub fn matrix(&self, o: H) -> Option<[f64; 6]> { let mut v = [0f32; 6]; (unsafe { (self.m.FPDFPageObj_GetMatrix)(o, v.as_mut_ptr()) } != 0).then(|| v.map(f64::from)) }
    pub fn set_matrix(&self, o: H, v: [f64; 6]) { unsafe { (self.m.FPDFPageObj_SetMatrix)(o, v.map(|x| x as f32).as_ptr()) }; }
    pub fn fill_color(&self, o: H) -> [u32; 4] { colour(self.m.FPDFPageObj_GetFillColor, o).unwrap_or([0, 0, 0, 255]) }
    pub fn font_size(&self, o: H) -> f64 { let mut s = 0f32; if unsafe { (self.m.FPDFTextObj_GetFontSize)(o, &mut s) } != 0 { s as f64 } else { 0.0 } }
    pub fn font_of(&self, o: H) -> H { unsafe { (self.m.FPDFTextObj_GetFont)(o) } }
    pub fn advance(&self, font: H, c: u32, size: f32) -> f64 { let mut w = 0f32; if unsafe { (self.m.FPDFFont_GetGlyphWidth)(font, c, size, &mut w) } != 0 { w as f64 } else { 0.0 } }
    pub fn load_font(&self, data: &[u8]) -> H { self.count_added(data.len()); unsafe { (self.m.FPDFText_LoadFont)(self.doc, data.as_ptr(), data.len() as u32, 2, 1) } }
    /// Verilen yazıyı taşıyan yeni yazı nesnesi; yazı tipi yazamıyorsa boş.
    pub fn text_object(&self, font: H, size: f64, text: &str) -> Option<H> {
        unsafe {
            let o = (self.m.FPDFPageObj_CreateTextObj)(self.doc, font, size as f32);
            if o.is_null() { return None }
            if (self.m.FPDFText_SetText)(o, utf16(text).as_ptr()) == 0 { (self.m.FPDFPageObj_Destroy)(o); return None }
            Some(o)
        }
    }
    /// Dolu dikdörtgen; sayfaya eklenmez.
    pub fn filled(&self, a: Area, c: Color) -> H { unsafe { let o = (self.m.FPDFPageObj_CreateNewRect)(a.l as f32, a.b as f32, (a.r - a.l) as f32, (a.t - a.b) as f32); if !o.is_null() { (self.m.FPDFPageObj_SetFillColor)(o, c[0], c[1], c[2], 255); (self.m.FPDFPath_SetDrawMode)(o, 1, 0); } o } }
    fn seen_box(&self, page: H, o: H) -> Option<Rect> { self.bounds(o).map(|b| self.to_seen(page, b.l, b.t, b.r, b.b)) }
    fn heavy(&self, f: H) -> bool { let n = self.font_name(f).to_lowercase(); ["bold", "black", "heavy"].iter().any(|w| n.contains(w)) || unsafe { (self.m.FPDFFont_GetWeight)(f) } >= 600 }

    // --- okuma

    pub fn links(&self, index: usize) -> R<Vec<PageLink>> {
        let (m, doc) = (self.m, self.doc);
        self.with_page(index, |page| {
            let mut list = vec![];
            for k in 0..unsafe { (m.FPDFPage_GetAnnotCount)(page) } {
                let _ = self.with_annot(page, k, |a| unsafe {
                    if (m.FPDFAnnot_GetSubtype)(a) != LINK { return Ok(()) }
                    let link = (m.FPDFAnnot_GetLink)(a);
                    let action = (m.FPDFLink_GetAction)(link);
                    let mut dest = (m.FPDFLink_GetDest)(doc, link);
                    if dest.is_null() && !action.is_null() { dest = (m.FPDFAction_GetDest)(doc, action) }
                    let to = if dest.is_null() { -1 } else { (m.FPDFDest_GetDestPageIndex)(doc, dest) };
                    let n = if action.is_null() { 0 } else { (m.FPDFAction_GetURIPath)(doc, action, null_mut(), 0) };
                    let uri = (n > 1).then(|| { let mut b = vec![0u8; n as usize]; (m.FPDFAction_GetURIPath)(doc, action, b.as_mut_ptr(), n); String::from_utf8_lossy(&b[..n as usize - 1]).into_owned() });
                    if to < 0 && uri.is_none() { return Ok(()) }
                    let mut v = [0f32; 4];
                    if (m.FPDFAnnot_GetRect)(a, v.as_mut_ptr()) != 0 { let [l, t, r, b] = v.map(f64::from); list.push(PageLink { rect: self.to_seen(page, l, t, r, b), page: usize::try_from(to).ok(), uri }) }
                    Ok(())
                });
            }
            Ok(list)
        })
    }
    /// Metnin içindeki, henüz bağlantı olmayan internet adresleri.
    pub fn web_links(&self, from: usize, count: usize) -> R<Vec<WebLink>> {
        let m = self.m;
        let mut out = vec![];
        for index in from..self.page_count().min(from.saturating_add(count)) {
            let have = self.links(index)?;
            self.with_text(index, |page, tp| unsafe {
                let w = (m.FPDFLink_LoadWebLinks)(tp);
                for i in 0..(m.FPDFLink_CountWebLinks)(w) {
                    let n = (m.FPDFLink_GetURL)(w, i, null_mut(), 0).max(1);
                    let mut b = vec![0u16; n as usize];
                    (m.FPDFLink_GetURL)(w, i, b.as_mut_ptr(), n);
                    let uri = String::from_utf16_lossy(&b[..n as usize - 1]);
                    // Kutular yazının kendi yönünde birleştirilir; sayfa ya da yazı dönük olabilir.
                    let (mut at, mut len, mut t) = (0, 0, [1f32, 0.0, 0.0, 1.0, 0.0, 0.0]);
                    if (m.FPDFLink_GetTextRange)(w, i, &mut at, &mut len) != 0 { (m.FPDFText_GetMatrix)(tp, at, t.as_mut_ptr()); }
                    let (cos, sin) = if t[0].abs() >= t[1].abs() { (if t[0] < 0.0 { -1.0 } else { 1.0 }, 0.0) } else { (0.0, t[1].signum() as f64) };
                    let mut rows: Vec<Rect> = vec![];
                    for r in 0..(m.FPDFLink_CountRects)(w, i) {
                        let mut v = [0f64; 4];
                        let [l, t, rr, bb] = &mut v;
                        if (m.FPDFLink_GetRect)(w, i, r, l, t, rr, bb) == 0 { continue }
                        grow(&mut rows, turned(Rect { x: v[0], y: v[3], w: v[2] - v[0], h: v[1] - v[3] }, cos, sin));
                    }
                    for r in rows {
                        let r = turned(r, cos, -sin);
                        let rect = self.to_seen(page, r.x, r.y + r.h, r.x + r.w, r.y);
                        let (x, y) = (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
                        if !have.iter().any(|h| x >= h.rect.x && x <= h.rect.x + h.rect.w && y >= h.rect.y && y <= h.rect.y + h.rect.h) { out.push(WebLink { page: index, rect, uri: uri.clone() }) }
                    }
                }
                (m.FPDFLink_CloseWebLinks)(w);
                Ok(())
            })?;
        }
        Ok(out)
    }
    pub fn line_at(&self, index: usize, x: f64, y: f64) -> R<Option<TextLine>> {
        self.with_text(index, |page, tp| {
            let row = self.pieces(page, tp, x, y);
            let Some(first) = row.first() else { return Ok(None) };
            let size = seen_size(self, first.obj);
            let [r, g, b, _] = self.fill_color(first.obj);
            Ok(Some(TextLine { text: joined(&row, size), size: round(size * 10.0) / 10.0, color: [r, g, b], rect: around(&row), bold: self.heavy(self.font_of(first.obj)) }))
        })
    }
    /// Tıklanan noktadaki satırın parçaları, soldan sağa. Araları açık olan sütunlar ayrı satır sayılır.
    fn pieces(&self, page: H, tp: H, x: f64, y: f64) -> Vec<Piece> {
        let read = object_texts(self, tp);
        let all: Vec<Piece> = self.objects(page).into_iter().filter(|&o| self.kind(o) == TEXT && self.mark_name(o).is_empty()).filter_map(|obj| {
            let rect = self.seen_box(page, obj)?;
            let text: String = read.read(obj).0.chars().filter(|c| !matches!(c, '\r' | '\n' | '\0')).collect();
            (!text.chars().all(crate::ara::blank) && unsafe { (self.m.FPDFTextObj_GetTextRenderMode)(obj) } != 3).then_some(Piece { obj, rect, text })
        }).collect();
        let near = |r: Rect| (r.x - x).max(0.0).max(x - r.x - r.w).hypot((r.y - y).max(0.0).max(y - r.y - r.h));
        let Some(hit) = all.iter().filter(|p| near(p.rect) < 4.0).min_by(|a, b| near(a.rect).total_cmp(&near(b.rect)).then((a.rect.w * a.rect.h).total_cmp(&(b.rect.w * b.rect.h)))).cloned() else { return vec![] };
        let of = |o: H| self.matrix(o).unwrap_or_default();
        let m = of(hit.obj);
        // Eğik ya da dikey yazıda satırın devamı aranmaz; yalnızca tıklanan parça değişir.
        if self.rotation(page) != 0 || m[1].abs() > 0.01 * m[0].abs() { return vec![hit] }
        let h = seen_size(self, hit.obj).max(4.0);
        let mut row: Vec<Piece> = all.into_iter().filter(|p| (of(p.obj)[5] - m[5]).abs() < h * 0.25).collect();
        row.sort_by(|a, b| a.rect.x.total_cmp(&b.rect.x));
        let i = row.iter().position(|p| p.obj == hit.obj).unwrap_or(0);
        let (mut from, mut to) = (i, i);
        while from > 0 && row[from].rect.x - row[from - 1].rect.x - row[from - 1].rect.w < h * 1.2 { from -= 1 }
        while to + 1 < row.len() && row[to + 1].rect.x - row[to].rect.x - row[to].rect.w < h * 1.2 { to += 1 }
        row[from..=to].to_vec()
    }

    // --- görüntü

    /// Sayfanın görüntüsü, üstüne `paint` uygulanmış JPEG olarak.
    pub fn picture(&self, index: usize, dpi: f64, bare: bool, paint: impl FnOnce(&mut Resim, f64)) -> R<Vec<u8>> {
        let b = self.render(index, dpi / 72.0, View { printing: true, crisp: false, bare })?;
        let mut p = Resim { data: b.data, w: b.width as usize, h: b.height as usize };
        paint(&mut p, dpi / 72.0);
        Ok(jpeg(&p, 88))
    }
    /// Sayfanın bütün içeriğini tek bir görüntüyle değiştirir; altta metin ya da çizim kalmaz.
    pub fn rasterize(&self, index: usize, dpi: f64, keep_notes: bool, paint: impl FnOnce(&mut Resim, f64)) -> R<()> { let jpg = self.picture(index, dpi, keep_notes, paint)?; self.only_picture(index, &jpg, keep_notes) }
    /// Sayfanın bütün içeriği yerine verilen görüntüyü koyar.
    pub fn only_picture(&self, index: usize, jpg: &[u8], keep_notes: bool) -> R<()> { self.with_page(index, |page| { self.lay_picture(page, jpg, keep_notes)?; self.commit(page) }) }
    /// Sayfa henüz yazılmaz: her yazışta PDFium bütün belgeyi baştan tarar.
    pub fn lay_picture(&self, page: H, jpg: &[u8], keep_notes: bool) -> R<()> {
        let m = self.m;
        unsafe {
            if !keep_notes { for k in (0..(m.FPDFPage_GetAnnotCount)(page)).rev() { (m.FPDFPage_RemoveAnnot)(page, k); } }
            for o in self.objects(page) { self.discard(page, o); }
            let obj = (m.FPDFPageObj_NewImageObj)(self.doc);
            self.count_added(jpg.len());
            if (m.EPDFImageObj_SetJpeg)(null_mut(), 0, obj, jpg.as_ptr(), jpg.len()) == 0 { return fail("Sayfa görüntüsü eklenemedi.") }
            let [o, a, b] = self.frame(page);
            (m.FPDFImageObj_SetMatrix)(obj, a[0] - o[0], a[1] - o[1], b[0] - o[0], b[1] - o[1], o[0], o[1]);
            (m.FPDFPage_InsertObject)(page, obj);
        }
        Ok(())
    }
    /// Görünen sayfanın sol altı, sağ altı ve sol üstü.
    fn frame(&self, page: H) -> [Point; 3] { let (w, h) = self.size_of(page); let at = Space::new(self, page); [at.to_page(0.0, h), at.to_page(w, h), at.to_page(0.0, 0.0)] }
}
/// Çeyrek dönüşlerle, (cos, sin) yönünü yataya getirir.
fn turned(r: Rect, cos: f64, sin: f64) -> Rect {
    let at = |x: f64, y: f64| (x * cos + y * sin, y * cos - x * sin);
    let (a, b) = (at(r.x, r.y), at(r.x + r.w, r.y + r.h));
    Rect { x: a.0.min(b.0), y: a.1.min(b.1), w: (a.0 - b.0).abs(), h: (a.1 - b.1).abs() }
}
/// Harf harf dizilmiş yazıda her harf ayrı kutudur; aynı satırda art arda gelenler birleşir.
fn grow(rows: &mut Vec<Rect>, r: Rect) {
    if let Some(l) = rows.last_mut() {
        // Nokta ve çizgi gibi alçak işaretler satırın harfleriyle aynı yükseklikte değildir.
        let (h, gap, mid) = (l.h.max(r.h), r.x - l.x - l.w, r.y + r.h / 2.0);
        if gap > -h && gap < h * 1.5 && mid > l.y - h * 0.5 && mid < l.y + l.h + h * 0.5 {
            let (x, y) = (l.x.min(r.x), l.y.min(r.y));
            *l = Rect { x, y, w: (l.x + l.w).max(r.x + r.w) - x, h: (l.y + l.h).max(r.y + r.h) - y };
            return
        }
    }
    rows.push(r)
}
#[derive(Clone)]
struct Piece { obj: H, rect: Rect, text: String }
/// Bazı programlar yazıyı eksi boyla ve ters çevrilmiş ölçekle yazar; görünen boy artıdır.
fn seen_size(d: &Belge, o: H) -> f64 { d.font_size(o).abs() * tall(d.matrix(o).unwrap_or_default()) }
fn tall(m: [f64; 6]) -> f64 { m[2].hypot(m[3]) }
fn joined(row: &[Piece], h: f64) -> String {
    let mut o = String::new();
    for (i, p) in row.iter().enumerate() {
        if i > 0 { let b = &row[i - 1]; if p.rect.x - b.rect.x - b.rect.w > h * 0.15 && !b.text.ends_with(' ') && !p.text.starts_with(' ') { o.push(' ') } }
        o += &p.text;
    }
    o.trim_end_matches(crate::ara::blank).into()
}
fn around(row: &[Piece]) -> Rect { let p: Vec<Point> = row.iter().flat_map(|p| crate::sekil::corners(p.rect)).collect(); crate::sekil::around(&p, 0.0) }

pub fn content_edit(d: &Belge, e: &Edit) -> R<()> {
    let (m, doc) = (d.m, d.doc);
    match e {
        Edit::Blank { at, w, h } => unsafe {
            let page = (m.FPDFPage_New)(doc, (*at).clamp(0, d.page_count() as i64) as c_int, *w, *h);
            if page.is_null() { return fail("Boş sayfa eklenemedi.") }
            (m.FPDFPage_GenerateContent)(page);
            (m.FPDF_ClosePage)(page);
            Ok(())
        },
        Edit::Overlay { pdf, tag, under, pages } => {
            let other = Belge::open(m, pdf.0.clone().into(), "")?;
            let mut ready: HashMap<usize, H> = HashMap::new();
            let r = pages.iter().try_for_each(|&Lay { page, source }| {
                d.valid(&[page])?;
                d.with_page(page, |p| unsafe {
                    let x = match ready.get(&source) { Some(x) => *x, None => { let x = (m.FPDF_NewXObjectFromPage)(doc, other.doc, source as c_int); if x.is_null() { return fail("Katman eklenemedi.") } ready.insert(source, x); x } };
                    let obj = (m.FPDF_NewFormObjectFromXObject)(x);
                    if obj.is_null() { return fail("Katman eklenemedi.") }
                    let (w, h) = d.size_of(p);
                    let [o, a, b] = d.frame(p);
                    d.set_matrix(obj, [(a[0] - o[0]) / w, (a[1] - o[1]) / w, (b[0] - o[0]) / h, (b[1] - o[1]) / h, o[0], o[1]]);
                    (m.FPDFPageObj_AddMark)(obj, cstr(&format!("MEDPDF_{tag}")).as_ptr());
                    // Alta konan katman, daha önce eklenen arka planın altında kalıp görünmez olmasın.
                    let ground = if tag == "background" { 0 } else { d.objects(p).into_iter().take_while(|&o| ["MEDPDF_background", "MEDPDF_renk"].contains(&&d.mark_name(o)[..])).count() };
                    if *under { d.insert_at(p, obj, ground); } else { (m.FPDFPage_InsertObject)(p, obj) }
                    d.commit(p)
                })
            });
            for x in ready.into_values() { unsafe { (m.FPDF_CloseXObject)(x) } }
            r
        }
        Edit::RemoveOverlay { tag, pages, quiet } => {
            let (mut n, name) = (0, format!("MEDPDF_{tag}"));
            for &i in pages { d.with_page(i, |p| {
                let own: Vec<H> = d.objects(p).into_iter().filter(|&o| d.mark_name(o) == name).collect();
                for &o in &own { n += d.discard(p, o) as usize }
                if own.is_empty() { Ok(()) } else { d.commit(p) }
            })? }
            if n == 0 && !quiet { return fail("Bu sayfalarda MED-PDF ile eklenmiş böyle bir içerik yok.") }
            Ok(())
        }
        Edit::Crop { pages, rect, margins } => pages.iter().try_for_each(|&i| { d.valid(&[i])?; d.with_page(i, |p| unsafe {
            if rect.is_none() && margins.is_none() { if let Some(v) = four(m.FPDFPage_GetMediaBox, p) { let v = v.map(|x| x as f32); (m.FPDFPage_SetCropBox)(p, v[0], v[1], v[2], v[3]) } return Ok(()) }
            let (w, h) = d.size_of(p);
            let g = margins.unwrap_or(Margins { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 });
            let r = rect.unwrap_or(Rect { x: g.left, y: g.top, w: w - g.left - g.right, h: h - g.top - g.bottom });
            let (x, y) = (r.x.max(0.0), r.y.max(0.0));
            let seen = Rect { x, y, w: w.min(r.x + r.w) - x, h: h.min(r.y + r.h) - y };
            if seen.w < 10.0 || seen.h < 10.0 { return fail(format!("{}. sayfa için kırpma alanı çok küçük.", i + 1)) }
            let u = to_user(&Space::new(d, p), seen);
            (m.FPDFPage_SetCropBox)(p, u.l as f32, u.b as f32, u.r as f32, u.t as f32);
            Ok(())
        }) }),
        Edit::Box { r#box, pages, inset } => pages.iter().try_for_each(|&i| { d.valid(&[i])?; d.with_page(i, |p| {
            let Some([l, b, r, t]) = four(m.FPDFPage_GetCropBox, p).or_else(|| four(m.FPDFPage_GetMediaBox, p)) else { return fail(CROP) };
            if r - l - 2.0 * inset < 10.0 || t - b - 2.0 * inset < 10.0 { return fail("Pay sayfaya sığmıyor.") }
            let set = match r#box { PageBox::Trim => m.FPDFPage_SetTrimBox, PageBox::Bleed => m.FPDFPage_SetBleedBox, PageBox::Art => m.FPDFPage_SetArtBox };
            unsafe { set(p, (l + inset) as f32, (b + inset) as f32, (r - inset) as f32, (t - inset) as f32) };
            Ok(())
        }) }),
        Edit::Links { items } => items.iter().try_for_each(|x| { d.valid(&[x.page])?; d.with_page(x.page, |p| unsafe {
            let a = (m.EPDFPage_CreateAnnot)(p, LINK);
            if a.is_null() { return fail("Bağlantı eklenemedi.") }
            let r = (|| {
                (m.FPDFAnnot_SetRect)(a, rectf(to_user(&Space::new(d, p), x.rect)).as_ptr());
                (m.FPDFAnnot_SetBorder)(a, 0.0, 0.0, 0.0);
                let action = match (&x.uri, x.target) {
                    (Some(u), _) => (m.EPDFAction_CreateURI)(doc, cstr(u).as_ptr()),
                    (None, Some(t)) => { d.valid(&[t])?; d.with_page(t, |to| Ok((m.EPDFAction_CreateGoTo)(doc, (m.EPDFDest_CreateXYZ)(to, 1, 0.0, 1, (m.FPDF_GetPageHeightF)(to), 0, 0.0))))? }
                    _ => return fail("Sayfa bulunamadı.")
                };
                if action.is_null() || (m.EPDFAnnot_SetAction)(a, action) == 0 { return fail("Bağlantı eklenemedi.") }
                Ok(())
            })();
            (m.FPDFPage_CloseAnnot)(a);
            r
        }) }),
        Edit::Unlink { pages } => pages.iter().try_for_each(|&i| d.with_page(i, |p| {
            for k in (0..unsafe { (m.FPDFPage_GetAnnotCount)(p) }).rev() { if d.with_annot(p, k, |a| Ok(unsafe { (m.FPDFAnnot_GetSubtype)(a) } == LINK)).unwrap_or(false) { unsafe { (m.FPDFPage_RemoveAnnot)(p, k) }; } }
            Ok(())
        })),
        Edit::Bookmark(b) => bookmark(d, b),
        Edit::Meta { values } => values.iter().try_for_each(|(k, v)| if unsafe { (m.EPDF_SetMetaText)(doc, cstr(k).as_ptr(), utf16(v).as_ptr()) } != 0 { Ok(()) } else { fail("Belge bilgisi yazılamadı.") }),
        Edit::Redact { items } => { for i in items.iter().map(|i| i.page).collect::<BTreeSet<_>>() { redact(d, i, &items.iter().filter(|x| x.page == i).map(|x| x.rect).collect::<Vec<_>>())? } Ok(()) }
        Edit::Shrink { dpi, quality } => (0..d.page_count()).try_for_each(|i| d.with_page(i, |p| shrink(d, p, *dpi, *quality))),
        // Bağlantılar yerinde kalır.
        Edit::Flatten { pages } => pages.iter().try_for_each(|&i| d.with_page(i, |p| unsafe {
            let is_link = |a: H| (m.FPDFAnnot_GetSubtype)(a) == LINK;
            let (mut own, links): (Vec<H>, Vec<H>) = (0..(m.FPDFPage_GetAnnotCount)(p)).map(|k| (m.FPDFPage_GetAnnot)(p, k)).filter(|a| !a.is_null()).partition(|&a| !is_link(a));
            let ok = own.is_empty() || (m.EPDFPage_FlattenAnnotations)(p, own.as_mut_ptr(), own.len() as c_int, 0, null_mut()) != 0;
            for a in own.into_iter().chain(links) { (m.FPDFPage_CloseAnnot)(a) }
            if !ok { return fail("Sayfa düzleştirilemedi.") }
            // Gizli ya da görünümü olmayanlar içeriğe işlenmez, silinir.
            for k in (0..(m.FPDFPage_GetAnnotCount)(p)).rev() { if !d.with_annot(p, k, |a| Ok(is_link(a))).unwrap_or(false) { (m.FPDFPage_RemoveAnnot)(p, k); } }
            Ok(())
        })),
        Edit::Straighten { page, angle } => { d.valid(&[*page])?; d.with_page(*page, |p| {
            let (w, h) = d.size_of(p);
            let [cx, cy] = Space::new(d, p).to_page(w / 2.0, h / 2.0);
            let (sin, cos) = (-angle * PI / 180.0).sin_cos();
            for o in d.objects(p) { unsafe { (m.FPDFPageObj_Transform)(o, cos, sin, -sin, cos, cx - cx * cos + cy * sin, cy - cx * sin - cy * cos) } }
            d.commit(p)
        }) }
        Edit::CleanScan { pages, mode } => pages.iter().try_for_each(|&i| { d.valid(&[i])?; d.rasterize(i, 200.0, false, |p, _| whiten(p, *mode)) }),
        Edit::ReplaceText { page, x, y, text, size, color, fit } => { d.valid(&[*page])?; replace_text(d, *page, [*x, *y], text, *size, *color, *fit) }
        Edit::RemoveAt { page, x, y, only } => at_point(d, *page, [*x, *y], *only, |p, list, _| { list.iter().try_for_each(|&l| kutu::remove(d, p, l))?; Ok(None) }),
        Edit::MoveAt { page, x, y, dx, dy, scale, angle } => at_point(d, *page, [*x, *y], Only::Any, |p, list, b| {
            // Nesneyi orta noktası çevresinde büyütür, döndürür ve kaydırır. `dx` sağa, `dy` aşağıdır (nokta).
            let (cx, cy) = (b.x + b.w / 2.0, b.y + b.h / 2.0);
            let at = Space::new(d, p);
            let (q, n) = (at.to_page(0.0, 0.0), at.to_page(*dx, *dy));
            let a = -angle * PI / 180.0;
            let (c, s) = (a.cos() * scale, a.sin() * scale);
            let t = [c, s, -s, c, cx - cx * c + cy * s + n[0] - q[0], cy - cx * s - cy * c + n[1] - q[1]];
            for &l in list { kutu::shift(d, l, t) }
            Ok(Some(crate::sekil::around(&crate::sekil::corners(b).map(|[x, y]| [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]), 0.0)))
        }),
        Edit::Block { page, block, guard, change, force } => { d.valid(&[*page])?; kutu::block_edit(d, *page, *force, kutu::Job::Change { block: *block, guard, change }) }
        Edit::AddText { page, x, y, width, lines, align, force } => { d.valid(&[*page])?; kutu::block_edit(d, *page, *force, kutu::Job::Add { x: *x, y: *y, width: *width, lines, align: *align }) }
        Edit::Lift { page, dpi, words, picture, rules, read } => {
            d.valid(&[*page])?;
            let own = read.as_ref().map(|b| serde_json::from_slice::<LiftPage>(&b.0)).transpose().or_else(|_| fail("Geçersiz işlem."))?;
            let (words, rules) = own.as_ref().map_or((words, rules), |o| (&o.words, &o.rules));
            kutu::lift(d, *page, *dpi, words, picture.as_ref().map(|p| &p.0[..]), rules)
        }
        Edit::RemoveObject { page, index } => d.with_page(*page, |p| { let o = unsafe { (m.FPDFPage_GetObject)(p, *index) }; if !d.discard(p, o) { return fail("Nesne silinemedi.") } d.commit(p) }),
        _ => fail("Geçersiz işlem.")
    }
}
fn bookmark(d: &Belge, e: &BookmarkEdit) -> R<()> {
    let (m, doc) = (d.m, d.doc);
    let walk = |path: &[usize]| -> R<H> {
        let mut at: H = null_mut();
        for &i in path { unsafe { at = (m.FPDFBookmark_GetFirstChild)(doc, at); for _ in 0..i { if at.is_null() { break } at = (m.FPDFBookmark_GetNextSibling)(doc, at) } } if at.is_null() { return fail("Yer imi bulunamadı.") } }
        Ok(at)
    };
    let aim = |b: H, page: usize, y: f64| d.with_page(page, |p| unsafe {
        let dest = (m.EPDFDest_CreateXYZ)(p, 1, 0.0, 1, Space::new(d, p).to_page(0.0, y)[1] as f32, 0, 0.0);
        if dest.is_null() || (m.EPDFBookmark_SetDest)(doc, b, dest) == 0 { return fail("Yer imi eklenemedi.") }
        Ok(())
    });
    match e {
        BookmarkEdit::Add { items } => items.iter().try_for_each(|x| {
            let (parent, t) = (walk(&x.parent)?, utf16(&x.title));
            let b = unsafe { if parent.is_null() { (m.EPDFBookmark_Create)(doc, t.as_ptr()) } else { (m.EPDFBookmark_AppendChild)(doc, parent, t.as_ptr()) } };
            if b.is_null() { return fail("Yer imi eklenemedi.") }
            aim(b, x.page, x.y.unwrap_or(0.0))
        }),
        BookmarkEdit::Rename { path, title } => if unsafe { (m.EPDFBookmark_SetTitle)(walk(path)?, utf16(title).as_ptr()) } != 0 { Ok(()) } else { fail("Ad değiştirilemedi.") },
        BookmarkEdit::Aim { path, page, y } => aim(walk(path)?, *page, *y),
        BookmarkEdit::Delete { path } => if unsafe { (m.EPDFBookmark_Delete)(doc, walk(path)?) } != 0 { Ok(()) } else { fail("Yer imi silinemedi.") }
    }
}
/// Gölge ve sararmayı siler: her bölgenin zemin parlaklığı bulunur, pikseller ona göre açılır.
pub fn whiten(p: &mut Resim, mode: Tone) {
    const S: usize = 32;
    let (w, h) = (p.w, p.h);
    let (gw, gh) = (w.div_ceil(S) + 1, h.div_ceil(S) + 1);
    let mut ground = vec![0f32; gw * gh];
    let mut v: Vec<f64> = vec![];
    for gy in 0..gh { for gx in 0..gw {
        v.clear();
        for y in ((gy * S).saturating_sub(S)..h.min(gy * S + S)).step_by(4) { for x in ((gx * S).saturating_sub(S)..w.min(gx * S + S)).step_by(4) { v.push(light(&p.data, (y * w + x) * 4)) } }
        v.sort_by(f64::total_cmp);
        // Koyu bir resmin içi zemin sanılmasın diye alt sınır konur.
        ground[gy * gw + gx] = v.get((v.len() as f64 * 0.85) as usize).copied().unwrap_or(255.0).max(150.0) as f32;
    } }
    for y in 0..h {
        let (gy, fy) = (y / S, (y % S) as f64 / S as f64);
        for x in 0..w {
            let (gx, fx) = (x / S, (x % S) as f64 / S as f64);
            let i = gy * gw + gx;
            let q = |k: usize| ground[k] as f64;
            let g = (q(i) * (1.0 - fx) + q(i + 1) * fx) * (1.0 - fy) + (q(i + gw) * (1.0 - fx) + q(i + gw + 1) * fx) * fy;
            let o = (y * w + x) * 4;
            let fix = |v: f64| ((v / g * 255.0 - 20.0) * (255.0 / 220.0)).clamp(0.0, 255.0);
            if mode == Tone::Color { for c in 0..3 { p.data[o + c] = fix(p.data[o + c] as f64) as u8 } }
            else { let l = fix(light(&p.data, o)); p.data[o..o + 3].fill(if mode == Tone::Bw { if l > 150.0 { 255 } else { 0 } } else { l as u8 }) }
        }
    }
}
/// Kalıcı karartma. Alanda yalnızca metin varsa harfler silinir ve üstüne siyah kutu konur. Resim, çizim ya da iç içe içerik varsa neyin görünür kaldığından emin olunamayacağı için sayfanın tamamı görüntüye çevrilir.
fn redact(d: &Belge, index: usize, rects: &[Rect]) -> R<()> {
    let m = d.m;
    let clean = d.with_page(index, |p| {
        let at = Space::new(d, p);
        let areas: Vec<Area> = rects.iter().map(|r| to_user(&at, *r)).collect();
        let over = |o: H| d.bounds(o).is_none_or(|b| areas.iter().any(|a| a.l < b.r && b.l < a.r && a.b < b.t && b.b < a.t));
        if d.objects(p).into_iter().any(|o| d.kind(o) != TEXT && over(o)) || unsafe { (m.FPDFPage_GetAnnotCount)(p) } > 0 { return Ok(false) }
        for a in areas { if unsafe { (m.EPDFText_RedactInRect)(p, rectf(a).as_ptr(), 1, 0) } == 0 { return Ok(false) } }
        d.commit(p)?;
        Ok(true)
    })?;
    // Silindiği varsayılmaz, bakılır: alanda hâlâ harf varsa sayfa görüntüye çevrilir.
    let hidden = || -> R<bool> { Ok(d.char_boxes(index)?.iter().any(|c| { let (x, y) = (c.rect.x + c.rect.w / 2.0, c.rect.y + c.rect.h / 2.0); rects.iter().any(|r| x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) })) };
    if clean && !hidden()? {
        return d.with_page(index, |p| { let at = Space::new(d, p); for r in rects { let o = d.filled(to_user(&at, *r), [0; 3]); unsafe { (m.FPDFPage_InsertObject)(p, o) } } d.commit(p) })
    }
    d.rasterize(index, 200.0, false, |p, s| {
        for r in rects { for y in (r.y * s).floor().max(0.0) as usize..p.h.min(((r.y + r.h) * s).ceil().max(0.0) as usize) { for x in (r.x * s).floor().max(0.0) as usize..p.w.min(((r.x + r.w) * s).ceil().max(0.0) as usize) { let o = (y * p.w + x) * 4; p.data[o..o + 4].copy_from_slice(&[0, 0, 0, 255]) } } }
    })
}
fn shrink(d: &Belge, page: H, dpi: f64, quality: u32) -> R<()> {
    let m = d.m;
    let mut touched = false;
    for o in d.objects(page) { unsafe {
        if d.kind(o) != IMAGE || (m.FPDFPageObj_HasTransparency)(o) != 0 { continue }
        let Some(b) = d.bounds(o) else { continue };
        let bmp = (m.FPDFImageObj_GetBitmap)(o);
        if bmp.is_null() { continue }
        let made = (|| {
            let [w, h, stride, kind] = [(m.FPDFBitmap_GetWidth)(bmp), (m.FPDFBitmap_GetHeight)(bmp), (m.FPDFBitmap_GetStride)(bmp), (m.FPDFBitmap_GetFormat)(bmp)].map(|v| v.max(0) as usize);
            let px = *[0, 1, 3, 4, 4].get(kind)?;
            let raw = (m.FPDFImageObj_GetImageDataRaw)(o, null_mut(), 0);
            // Küçük resimler ve tek renkli taramalar yeniden sıkıştırılınca büyür ya da bozulur.
            if px == 0 || w * h < 10_000 || raw < 8_000 { return None }
            let mut meta = [0u32; 16];
            if (m.FPDFImageObj_GetImageMetadata)(o, page, meta.as_mut_ptr()) != 0 && meta[4] == 1 { return None }
            let scale = (dpi / 72.0 * ((b.r - b.l) / w as f64).max((b.t - b.b) / h as f64)).min(1.0);
            let (nw, nh) = (round(w as f64 * scale).max(1.0) as usize, round(h as f64 * scale).max(1.0) as usize);
            let src = std::slice::from_raw_parts((m.FPDFBitmap_GetBuffer)(bmp), stride * h);
            let mut out = vec![255u8; nw * nh * 4];
            // Kutu ortalaması: küçültürken yazı kenarları kırılmaz.
            let span = |i: usize, from: usize, to: usize| { let a = i * from / to; (a, (a + 1).max((i + 1) * from / to)) };
            for y in 0..nh { let (y0, y1) = span(y, h, nh); for x in 0..nw {
                let (x0, x1) = span(x, w, nw);
                let (mut s, mut n) = ([0usize; 3], 0);
                for yy in y0..y1 { for xx in x0..x1 { let q = yy * stride + xx * px; for c in 0..3 { s[c] += src[if px == 1 { q } else { q + 2 - c }] as usize } n += 1 } }
                for c in 0..3 { out[(y * nw + x) * 4 + c] = (s[c] / n) as u8 }
            } }
            let jpg = jpeg(&Resim { data: out, w: nw, h: nh }, quality.clamp(1, 100));
            ((jpg.len() as f64) < raw as f64 * 0.95).then_some(jpg)
        })();
        (m.FPDFBitmap_Destroy)(bmp);
        if let Some(j) = made { d.count_added(j.len()); if (m.EPDFImageObj_SetJpeg)(null_mut(), 0, o, j.as_ptr(), j.len()) != 0 { touched = true } }
    } }
    if touched { d.commit(page) } else { Ok(()) }
}
fn replace_text(d: &Belge, index: usize, at: Point, text: &str, want: f64, color: Color, fit: bool) -> R<()> {
    use unicode_normalization::UnicodeNormalization;
    let m = d.m;
    let mut line = String::new();
    for c in text.chars() { if matches!(c, '\r' | '\n') { if !line.ends_with('\u{1}') { line.push('\u{1}') } } else { line.push(c) } }
    let text: String = line.replace('\u{1}', " ").nfc().collect();
    d.with_text(index, |page, tp| {
        let row = d.pieces(page, tp, at[0], at[1]);
        let Some(first) = row.first().map(|p| p.obj) else { return fail("Burada değiştirilebilen yazı yok.") };
        let font = d.font_of(first);
        let place = d.matrix(first).unwrap_or_default();
        let size = d.font_size(first);
        let now = seen_size(d, first);
        let alpha = d.fill_color(first)[3];
        // Gömülü yazı tipinde yalnızca belgede geçen harfler olabilir; bu sayfada görülen harflere güvenilir.
        let name = d.font_name(font);
        let read = object_texts(d, tp);
        let mut had: HashSet<char> = HashSet::new();
        for o in d.objects(page) { if d.kind(o) == TEXT && d.font_name(d.font_of(o)) == name { let (t, fixed) = read.read(o); had.extend(t.chars().filter(|c| !fixed || *c != 'i')) } }
        let spot = d.objects(page).iter().position(|&o| o == first).unwrap_or(0);
        // Kalın görünsün diye iki kez yazılmış satırın kopyası da değişir.
        let twin = copies(d, page, first).into_iter().find(|&o| row.iter().all(|p| p.obj != o)).and_then(|o| { let (a, b) = (d.bounds(first)?, d.bounds(o)?); Some((b.l - a.l, b.b - a.b, d.fill_color(o))) });
        let mut gone: Vec<H> = vec![];
        for o in row.iter().flat_map(|p| std::iter::once(p.obj).chain(copies(d, page, p.obj))) { if !gone.contains(&o) { gone.push(o) } }
        let remove = || gone.iter().try_for_each(|&o| if d.discard(page, o) { Ok(()) } else { fail("Yazı değiştirilemedi.") });
        if text.chars().all(crate::ara::blank) { remove()?; return d.commit(page) }
        let mut made = if text.chars().all(|c| had.contains(&c) && (c == ' ' || d.advance(font, c as u32, 10.0) > 0.0)) { d.text_object(font, size, &text) } else { None };
        if made.is_none() {
            let bold = d.heavy(font);
            let own = Yazi::new(false);
            let mut missing: Vec<String> = vec![];
            for c in text.chars() { if !own.has(c) && !missing.contains(&c.to_string()) { missing.push(c.to_string()) } }
            missing.truncate(8);
            if !missing.is_empty() { return fail(format!("Şu karakterler henüz yazılamıyor: {}", missing.join(" "))) }
            let f = d.load_font(if bold { BOLD } else { REGULAR });
            if !f.is_null() { made = d.text_object(f, size, &text) }
        }
        let Some(made) = made else { return fail("Yazı değiştirilemedi.") };
        let again = twin.and_then(|t| Some((d.text_object(d.font_of(made), size, &text)?, t)));
        unsafe { (m.FPDFPageObj_SetFillColor)(made, color[0], color[1], color[2], alpha) };
        let k = want / now;
        let put = |sx: f64| d.set_matrix(made, [place[0] * k * sx, place[1] * k * sx, place[2] * k, place[3] * k, place[4], place[5]]);
        put(1.0);
        d.insert_at(page, made, spot);
        let width = around(&row).w;
        if fit && let Some(b) = d.seen_box(page, made) && b.w > width { put(width / b.w) }
        if let Some((o, (dx, dy, c))) = again {
            let m6 = d.matrix(made).unwrap_or(place);
            d.set_matrix(o, [m6[0], m6[1], m6[2], m6[3], m6[4] + dx, m6[5] + dy]);
            let c = if c[..3] == d.fill_color(first)[..3] { [color[0], color[1], color[2], c[3]] } else { c };
            unsafe { (m.FPDFPageObj_SetFillColor)(o, c[0], c[1], c[2], c[3]) };
            d.insert_at(page, o, spot + 1);
        }
        remove()?;
        d.commit(page)
    })
}
/// Kalın görünsün diye yazının hemen yanına yeniden çizilmiş kopyaları.
fn copies(d: &Belge, page: H, o: H) -> Vec<H> {
    let Some(b) = d.bounds(o).filter(|_| d.kind(o) == TEXT) else { return vec![] };
    let (font, size) = (d.font_of(o), seen_size(d, o));
    d.objects(page).into_iter().filter(|&q| q != o && d.kind(q) == TEXT && d.font_of(q) == font && d.bounds(q).is_some_and(|c| (c.l - b.l).hypot(c.b - b.b) < 0.3 * size && (c.r - c.l - b.r + b.l).abs() < 0.05 * size && (c.t - c.b - b.t + b.b).abs() < 0.05 * size)).collect()
}
/// Noktadaki nesneye `act` uygulanır; kutusu sayfanın kendi koordinatındadır. Grubun içindeki nesnede sayfanın kalanı değişirse iş geri çevrilir.
fn at_point(d: &Belge, page: usize, at: Point, only: Only, act: impl FnOnce(H, &[Leaf], Rect) -> R<Option<Rect>>) -> R<()> {
    d.valid(&[page])?;
    let look = || d.render(page, 1.0, View::default());
    let before = look()?;
    let inner = d.with_page(page, |p| {
        let l = object_at(d, p, at[0], at[1], only)?;
        let Some(b) = kutu::seen_rect(d, &l) else { return fail("Nesnenin yeri okunamadı.") };
        let list: Vec<Leaf> = std::iter::once(l).chain(copies(d, p, l.obj).into_iter().filter(|_| l.form.is_null()).map(kutu::alone)).collect();
        let to = act(p, &list, b)?;
        d.commit(p)?;
        Ok((!l.form.is_null()).then(|| [Some(b), to].into_iter().flatten().map(|b| d.to_seen(p, b.x, b.y + b.h, b.x + b.w, b.y)).collect::<Vec<_>>()))
    })?;
    let Some(places) = inner else { return Ok(()) };
    let after = look()?;
    // İç içe gruplarda PDFium değişikliği yazmayabilir; yapılmamış iş yapıldı denmez.
    if before.data == after.data { return fail("Bu nesne sayfadaki bir grubun parçası; ayrı değiştirilemiyor.") }
    kutu::guard_page(&before, &after, &places).or_else(|_| fail("Bu nesne sayfadaki bir grubun parçası; sayfanın kalanı bozulmadan değiştirilemiyor."))
}
/// Noktadaki en üstteki nesne. Sayfanın çoğu tek bir grupta (Form XObject) olabilir; büyük ya da yazılı grubun bütünü değil içindeki nesne alınır, küçük çizim grubu (logo) bütündür.
fn object_at(d: &Belge, page: H, x: f64, y: f64, only: Only) -> R<Leaf> {
    let on = |l: &Leaf| kutu::seen_rect(d, l).map(|b| d.to_seen(page, b.x, b.y + b.h, b.x + b.w, b.y)).is_some_and(|r| x >= r.x - 2.0 && x <= r.x + r.w + 2.0 && y >= r.y - 2.0 && y <= r.y + r.h + 2.0);
    let (w, h) = d.size_of(page);
    d.objects(page).into_iter().map(kutu::alone).enumerate().rev().filter(|(_, l)| on(l)).find_map(|(i, l)| {
        let own = if d.kind(l.obj) == FORM && d.mark_name(l.obj).is_empty() { kutu::inside(d, l.obj, i) } else { vec![] };
        if !own.is_empty() && (only == Only::Image || own.iter().any(|l| d.kind(l.obj) == TEXT) || d.seen_box(page, l.obj).is_some_and(|r| r.w * r.h > 0.1 * w * h)) { return own.into_iter().rfind(|l| (only == Only::Any || d.kind(l.obj) == IMAGE) && on(l)) }
        (only == Only::Any || d.kind(l.obj) == IMAGE).then_some(l)
    }).map_or_else(|| fail(if only == Only::Image { "Burada resim yok." } else { "Burada silinebilen ya da taşınabilen bir şey yok." }), Ok)
}
#[cfg(test)]
mod tests {
    use super::{Edit, LiftPage, Rect, grow};
    /// Sözcükler ek olarak gelir; istek okunurken açılmaz.
    #[test]
    fn lifted_words_arrive_as_bytes() {
        let page = br##"{"formulas":0,"dpi":200,"words":[{"text":"\u011f","x":1.5,"base":20,"ink":{"x":1,"y":2,"w":3,"h":4},"size":10,"stretch":1,"bold":false,"italic":true,"color":[0,0,0],"family":"Arial"}],"rules":[{"down":true,"at":1,"a":2,"b":3,"thick":0.5,"color":[1,2,3]}]}"##;
        let (e, _) = crate::tel::with_parts(vec![page.to_vec()], || serde_json::from_value::<Edit>(serde_json::json!({ "type": "lift", "page": 3, "dpi": 200, "read": { "$b": 0 } })));
        let Ok(Edit::Lift { page: 3, words, picture: None, rules, read: Some(b), .. }) = e else { panic!() };
        assert!(words.is_empty() && rules.is_empty());
        let p: LiftPage = serde_json::from_slice(&b.0).unwrap();
        assert_eq!((&p.words[0].text[..], p.words[0].x, p.words[0].italic, p.rules[0].thick), ("ğ", 1.5, true, 0.5));
    }
    #[test]
    fn letters_of_an_address_join_per_line() {
        let r = |x, y, w, h| Rect { x, y, w, h };
        let mut rows = vec![];
        // "w.a_" ve alt satırda "b-"
        for l in [r(100.0, 105.0, 7.0, 5.0), r(108.0, 109.0, 2.0, 1.0), r(111.0, 105.0, 5.0, 5.0), r(117.0, 111.0, 5.0, 0.5), r(50.0, 115.0, 5.0, 7.0), r(56.0, 119.0, 3.0, 1.0)] { grow(&mut rows, l) }
        assert_eq!(rows, [r(100.0, 105.0, 22.0, 6.5), r(50.0, 115.0, 9.0, 7.0)]);
    }
}
