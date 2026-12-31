//! PDFium bağları. Kitaplık çalışırken açılır; işlevler bir kez bulunur ve süreç boyunca kalır.
#![allow(non_snake_case)]
use std::ffi::{c_char, c_int, c_ulong, c_void};
use std::path::Path;
use std::sync::OnceLock;

pub type H = *mut c_void;
/// Dosyayı PDFium'a kopyalamadan okutur.
#[repr(C)]
pub struct FileAccess { pub len: c_ulong, pub get: unsafe extern "C" fn(H, c_ulong, *mut u8, c_ulong) -> c_int, pub param: H }
#[repr(C)]
pub struct FileWrite { pub version: c_int, pub write: unsafe extern "C" fn(*mut FileWrite, *const c_void, c_ulong) -> c_int }
#[repr(C)]
struct Config { version: c_int, fonts: *const *const c_char, isolate: H, slot: u32, platform: H, renderer: c_int }
#[repr(C)]
#[derive(Clone, Copy)]
struct SystemTime([u16; 8]);
/// Form ortamının geri çağrıları. Motor sayfayı kendi tutar; bu yüzden hepsi boş iş yapar.
#[repr(C)]
pub struct FormInfo {
    version: c_int, release: Option<unsafe extern "C" fn(H)>,
    invalidate: unsafe extern "C" fn(H, H, f64, f64, f64, f64), selected: unsafe extern "C" fn(H, H, f64, f64, f64, f64), cursor: unsafe extern "C" fn(H, c_int),
    set_timer: unsafe extern "C" fn(H, c_int, H) -> c_int, kill_timer: unsafe extern "C" fn(H, c_int), time: unsafe extern "C" fn(H) -> SystemTime, change: unsafe extern "C" fn(H),
    page: unsafe extern "C" fn(H, H, c_int) -> H, current: unsafe extern "C" fn(H, H) -> H, rotation: unsafe extern "C" fn(H, H) -> c_int, named: unsafe extern "C" fn(H, H),
    focus: unsafe extern "C" fn(H, H, c_ulong, c_int), uri: unsafe extern "C" fn(H, H), goto: unsafe extern "C" fn(H, c_int, c_int, H, c_int), js: H,
    /// 2. sürümün alanları; sürüm 1 dendiği için okunmaz, yalnızca yer tutar.
    rest: [usize; 24],
}
impl FormInfo {
    pub fn new() -> Box<FormInfo> {
        unsafe extern "C" fn area(_: H, _: H, _: f64, _: f64, _: f64, _: f64) {}
        unsafe extern "C" fn int(_: H, _: c_int) {}
        unsafe extern "C" fn timer(_: H, _: c_int, _: H) -> c_int { 0 }
        unsafe extern "C" fn time(_: H) -> SystemTime { SystemTime([0; 8]) }
        unsafe extern "C" fn one(_: H) {}
        unsafe extern "C" fn page(_: H, _: H, _: c_int) -> H { std::ptr::null_mut() }
        unsafe extern "C" fn current(_: H, _: H) -> H { std::ptr::null_mut() }
        unsafe extern "C" fn rotation(_: H, _: H) -> c_int { 0 }
        unsafe extern "C" fn two(_: H, _: H) {}
        unsafe extern "C" fn focus(_: H, _: H, _: c_ulong, _: c_int) {}
        unsafe extern "C" fn goto(_: H, _: c_int, _: c_int, _: H, _: c_int) {}
        Box::new(FormInfo { version: 1, release: None, invalidate: area, selected: area, cursor: int, set_timer: timer, kill_timer: int, time, change: one, page, current, rotation, named: two, focus, uri: two, goto, js: std::ptr::null_mut(), rest: [0; 24] })
    }
}

macro_rules! api {
    ($($n:ident($($a:ty),*) $(-> $r:ty)?;)*) => {
        pub struct Api { $(pub $n: unsafe extern "C" fn($($a),*) $(-> $r)?,)* /// Nesnenin hangi akıştan geldiğini tutan alanın yeri.
            stream: usize, _lib: libloading::Library }
        impl Api {
            fn load(p: &Path) -> Result<Api, String> {
                let lib = unsafe { libloading::Library::new(p) }.map_err(|e| format!("PDFium açılamadı: {e}"))?;
                Ok(Api { $($n: *unsafe { lib.get(concat!(stringify!($n), "\0").as_bytes()) }.map_err(|e| format!("PDFium eksik: {e}"))?,)* stream: 0, _lib: lib })
            }
        }
    }
}
api! {
    FPDF_InitLibraryWithConfig(*const c_void);
    FPDF_LoadCustomDocument(*mut FileAccess, *const c_char) -> H; FPDF_GetLastError() -> c_ulong; FPDF_CloseDocument(H);
    FPDFDOC_InitFormFillEnvironment(H, *mut FormInfo) -> H; FPDFDOC_ExitFormFillEnvironment(H);
    FORM_OnAfterLoadPage(H, H); FORM_OnBeforeClosePage(H, H); FPDF_FFLDraw(H, H, H, c_int, c_int, c_int, c_int, c_int, c_int);
    FPDF_LoadPage(H, c_int) -> H; FPDF_ClosePage(H); FPDF_GetPageCount(H) -> c_int; FPDF_GetPageSizeByIndexF(H, c_int, *mut f32) -> c_int;
    FPDF_GetPageWidthF(H) -> f32; FPDF_GetPageHeightF(H) -> f32; FPDFPage_GetRotation(H) -> c_int; FPDFPage_SetRotation(H, c_int);
    FPDFPage_Delete(H, c_int); FPDF_MovePages(H, *const c_int, c_ulong, c_int) -> c_int; FPDF_ImportPagesByIndex(H, H, *const c_int, c_ulong, c_int) -> c_int;
    FPDF_PageToDevice(H, c_int, c_int, c_int, c_int, c_int, f64, f64, *mut c_int, *mut c_int) -> c_int; FPDF_DeviceToPage(H, c_int, c_int, c_int, c_int, c_int, c_int, c_int, *mut f64, *mut f64) -> c_int;
    FPDFPage_CountObjects(H) -> c_int; FPDFPage_GetObject(H, c_int) -> H; FPDFPageObj_GetType(H) -> c_int; FPDFPageObj_GetBounds(H, *mut f32, *mut f32, *mut f32, *mut f32) -> c_int;
    FPDFPage_InsertObject(H, H); FPDFPage_GenerateContent(H) -> c_int; FPDFPageObj_NewImageObj(H) -> H; FPDFImageObj_SetMatrix(H, f64, f64, f64, f64, f64, f64) -> c_int; EPDFImageObj_SetPng(*mut H, c_int, H, *const u8, usize) -> c_int;
    FPDF_GetMetaText(H, *const c_char, *mut u16, c_ulong) -> c_ulong; FPDF_GetFileVersion(H, *mut c_int) -> c_int; FPDF_GetDocPermissions(H) -> c_ulong; FPDFCatalog_IsTagged(H) -> c_int;
    EPDF_IsEncrypted(H) -> c_int; EPDF_IsOwnerUnlocked(H) -> c_int; EPDF_RemoveEncryption(H) -> c_int; EPDF_SetEncryption(H, *const c_char, *const c_char, c_ulong) -> c_int;
    FPDFBitmap_CreateEx(c_int, c_int, c_int, *mut u8, c_int) -> H; FPDFBitmap_FillRect(H, c_int, c_int, c_int, c_int, c_ulong) -> c_int; FPDFBitmap_GetBuffer(H) -> *mut u8; FPDFBitmap_Destroy(H);
    FPDF_RenderPageBitmap(H, H, c_int, c_int, c_int, c_int, c_int, c_int);
    FPDFText_LoadPage(H) -> H; FPDFText_ClosePage(H); FPDFText_CountChars(H) -> c_int; FPDFText_GetUnicode(H, c_int) -> u32; FPDFText_GetLooseCharBox(H, c_int, *mut f32) -> c_int;
    FPDFText_GetCharBox(H, c_int, *mut f64, *mut f64, *mut f64, *mut f64) -> c_int; FPDFText_GetCharOrigin(H, c_int, *mut f64, *mut f64) -> c_int; FPDFText_GetMatrix(H, c_int, *mut f32) -> c_int;
    FPDFText_GetFontWeight(H, c_int) -> c_int; FPDFText_GetFillColor(H, c_int, *mut u32, *mut u32, *mut u32, *mut u32) -> c_int; FPDFText_GetFontInfo(H, c_int, *mut u8, c_ulong, *mut c_int) -> c_ulong; FPDFImageObj_GetRenderedBitmap(H, H, H) -> H;
    FPDFText_GetFontSize(H, c_int) -> f64; FPDFText_GetTextObject(H, c_int) -> H; FPDFTextObj_GetFont(H) -> H;
    FPDFText_CountRects(H, c_int, c_int) -> c_int; FPDFText_GetRect(H, c_int, *mut f64, *mut f64, *mut f64, *mut f64) -> c_int; FPDFText_GetBoundedText(H, f64, f64, f64, f64, *mut u16, c_int) -> c_int;
    FPDFText_FindStart(H, *const u16, c_ulong, c_int) -> H; FPDFText_FindNext(H) -> c_int; FPDFText_GetSchResultIndex(H) -> c_int; FPDFText_GetSchCount(H) -> c_int; FPDFText_FindClose(H);
    FPDFFont_GetIsEmbedded(H) -> c_int; FPDFFont_GetFontData(H, *mut u8, usize, *mut usize) -> c_int; FPDFFont_GetBaseFontName(H, *mut u8, usize) -> usize;
    FPDFBookmark_GetFirstChild(H, H) -> H; FPDFBookmark_GetNextSibling(H, H) -> H; FPDFBookmark_GetTitle(H, *mut u16, c_ulong) -> c_ulong; FPDFBookmark_GetDest(H, H) -> H; FPDFDest_GetDestPageIndex(H, H) -> c_int;
    FPDFDest_GetLocationInPage(H, *mut c_int, *mut c_int, *mut c_int, *mut f32, *mut f32, *mut f32) -> c_int; FPDFDest_GetView(H, *mut c_ulong, *mut f32) -> c_ulong; EPDFDest_CreateView(H, c_ulong, *const f32, c_ulong) -> H;
    FPDFDoc_GetAttachmentCount(H) -> c_int; FPDFDoc_GetAttachment(H, c_int) -> H; FPDFDoc_AddAttachment(H, *const u16) -> H; FPDFDoc_DeleteAttachment(H, c_int) -> c_int;
    FPDFAttachment_GetName(H, *mut u16, c_ulong) -> c_ulong; FPDFAttachment_GetFile(H, *mut u8, c_ulong, *mut c_ulong) -> c_int; FPDFAttachment_SetFile(H, H, *const u8, c_ulong) -> c_int;
    EPDFPage_GetAnnotCountRaw(H, c_int) -> c_int; EPDFPage_GetAnnotRaw(H, c_int, c_int) -> H; FPDFPage_GetAnnotCount(H) -> c_int; FPDFPage_GetAnnot(H, c_int) -> H; FPDFPage_CloseAnnot(H); FPDFAnnot_GetSubtype(H) -> c_int; FPDFAnnot_GetFileAttachment(H) -> H;
    FPDF_GetSignatureCount(H) -> c_int; FPDF_GetSignatureObject(H, c_int) -> H; FPDFSignatureObj_GetByteRange(H, *mut c_int, c_ulong) -> c_ulong; FPDFSignatureObj_GetContents(H, *mut u8, c_ulong) -> c_ulong;
    FPDFSignatureObj_GetSubFilter(H, *mut u8, c_ulong) -> c_ulong; FPDFSignatureObj_GetReason(H, *mut u16, c_ulong) -> c_ulong; FPDFSignatureObj_GetTime(H, *mut u8, c_ulong) -> c_ulong; FPDFSignatureObj_GetDocMDPPermission(H) -> u32;
    FPDF_SaveAsCopy(H, *mut FileWrite, c_ulong) -> c_int;
    EPDFPage_CreateAnnot(H, c_int) -> H; FPDFPage_GetAnnotIndex(H, H) -> c_int; FPDFPage_RemoveAnnot(H, c_int) -> c_int; EPDFAnnot_GenerateAppearance(H) -> c_int; EPDFAnnot_SetAppearanceFromPage(H, H, c_int) -> c_int;
    FPDFAnnot_GetRect(H, *mut f32) -> c_int; FPDFAnnot_SetRect(H, *const f32) -> c_int; FPDFAnnot_GetFlags(H) -> c_int; FPDFAnnot_SetFlags(H, c_int) -> c_int; FPDFAnnot_GetAP(H, c_int, *mut u16, c_ulong) -> c_ulong;
    FPDFAnnot_GetStringValue(H, *const c_char, *mut u16, c_ulong) -> c_ulong; FPDFAnnot_SetStringValue(H, *const c_char, *const u16) -> c_int; FPDFAnnot_GetNumberValue(H, *const c_char, *mut f32) -> c_int;
    FPDFAnnot_GetLinkedAnnot(H, *const c_char) -> H; EPDFAnnot_SetLinkedAnnot(H, *const c_char, H) -> c_int; EPDFAnnot_GetReplyType(H) -> c_int; EPDFAnnot_SetReplyType(H, c_int) -> c_int; EPDFAnnot_SetIntent(H, *const c_char) -> c_int;
    EPDFAnnot_GetColor(H, c_int, *mut u32, *mut u32, *mut u32) -> c_int; EPDFAnnot_SetColor(H, c_int, u32, u32, u32) -> c_int; EPDFAnnot_GetMKColor(H, c_int, *mut u32, *mut u32, *mut u32) -> c_int;
    EPDFAnnot_GetBorderStyle(H, *mut f32) -> c_int; EPDFAnnot_SetBorderStyle(H, c_int, f32) -> c_int; EPDFAnnot_SetBorderEffect(H, f32) -> c_int;
    EPDFAnnot_GetDefaultAppearance(H, *mut c_int, *mut f32, *mut u32, *mut u32, *mut u32) -> c_int; EPDFAnnot_SetDefaultAppearance(H, c_int, f32, u32, u32, u32) -> c_int; EPDFAnnot_GetTextAlignment(H) -> c_int;
    EPDFAnnot_GetCalloutLineCount(H) -> c_ulong; EPDFAnnot_GetCalloutLine(H, *mut f32, c_ulong) -> c_ulong; EPDFAnnot_SetCalloutLine(H, *const f32, c_ulong) -> c_int;
    EPDFAnnot_GetRectangleDifferences(H, *mut f32, *mut f32, *mut f32, *mut f32) -> c_int; EPDFAnnot_SetRectangleDifferences(H, f32, f32, f32, f32) -> c_int;
    EPDFAnnot_SetLine(H, *const f32, *const f32) -> c_int; EPDFAnnot_SetLineEndings(H, c_int, c_int) -> c_int; EPDFAnnot_SetVertices(H, *const f32, c_ulong) -> c_int; FPDFAnnot_AppendAttachmentPoints(H, *const f32) -> c_int;
    FPDFAnnot_AddInkStroke(H, *const f32, usize) -> c_int; FPDFAnnot_GetInkListCount(H) -> c_ulong; FPDFAnnot_GetInkListPath(H, c_ulong, *mut f32, c_ulong) -> c_ulong; FPDFAnnot_RemoveInkList(H) -> c_int; FPDFAnnot_AddFileAttachment(H, *const u16) -> H;
    FPDFAnnot_GetFormFieldType(H, H) -> c_int; FPDFAnnot_GetFormFieldFlags(H, H) -> c_int; FPDFAnnot_GetFormFieldName(H, H, *mut u16, c_ulong) -> c_ulong; FPDFAnnot_GetFormFieldAlternateName(H, H, *mut u16, c_ulong) -> c_ulong;
    FPDFAnnot_GetFormFieldValue(H, H, *mut u16, c_ulong) -> c_ulong; FPDFAnnot_GetFormFieldExportValue(H, H, *mut u16, c_ulong) -> c_ulong; FPDFAnnot_GetFormAdditionalActionJavaScript(H, H, c_int, *mut u16, c_ulong) -> c_ulong;
    FPDFAnnot_GetOptionCount(H, H) -> c_int; FPDFAnnot_GetOptionLabel(H, H, c_int, *mut u16, c_ulong) -> c_ulong; FPDFAnnot_IsChecked(H, H) -> c_int; FPDFAnnot_GetFormControlCount(H, H) -> c_int;
    FPDFAnnot_GetFontColor(H, H, *mut u32, *mut u32, *mut u32) -> c_int; FPDFAnnot_GetFontSize(H, H, *mut f32) -> c_int; EPDFAnnot_GetObjectNumber(H) -> u32;
    EPDFForm_LoadModel(H) -> H; EPDFForm_CloseModel(H); EPDFForm_CountFields(H) -> c_int; EPDFForm_CountFieldWidgets(H, c_int) -> c_int; EPDFForm_GetFieldWidgetObjNum(H, c_int, c_int) -> u32; EPDFForm_GetFieldObjNum(H, c_int) -> u32;
    EPDFForm_GetFieldFamily(H, c_int) -> c_int; EPDFForm_GetFieldWidgetOnState(H, c_int, c_int, *mut u8, c_ulong) -> c_ulong; EPDFForm_SetToggle(H, u32, *const c_char, *mut u32, c_ulong, *mut c_ulong) -> c_int;
    EPDFForm_SetTextValue(H, u32, *const u16, *mut u32, c_ulong, *mut c_ulong) -> c_int; EPDFForm_SetChoiceValues(H, u32, *const *const u16, c_ulong, *mut u32, c_ulong, *mut c_ulong) -> c_int;
    FPDF_CreateNewDocument() -> H; FPDFPage_New(H, c_int, f64, f64) -> H; FPDFPageObj_CountMarks(H) -> c_int; FPDFPageObj_GetMark(H, c_ulong) -> H; FPDFPageObjMark_GetName(H, *mut u16, c_ulong, *mut c_ulong) -> c_int; FPDFPageObj_AddMark(H, *const c_char) -> H;
    FPDFPageObj_GetMatrix(H, *mut f32) -> c_int; FPDFPageObj_SetMatrix(H, *const f32) -> c_int; FPDFPageObj_Transform(H, f64, f64, f64, f64, f64, f64); FPDFPageObj_TransformClipPath(H, f64, f64, f64, f64, f64, f64); FPDFPageObj_Destroy(H);
    FPDFPage_RemoveObject(H, H) -> c_int; FPDFPage_InsertObjectAtIndex(H, H, usize) -> c_int; FPDFFormObj_CountObjects(H) -> c_int; FPDFFormObj_GetObject(H, c_ulong) -> H; FPDFFormObj_RemoveObject(H, H) -> c_int;
    FPDF_NewXObjectFromPage(H, H, c_int) -> H; FPDF_CloseXObject(H); FPDF_NewFormObjectFromXObject(H) -> H; EPDFPage_FlattenAnnotations(H, *mut H, c_int, c_int, *mut c_int) -> c_int;
    FPDFPage_GetMediaBox(H, *mut f32, *mut f32, *mut f32, *mut f32) -> c_int; FPDFPage_GetCropBox(H, *mut f32, *mut f32, *mut f32, *mut f32) -> c_int; FPDFPage_SetCropBox(H, f32, f32, f32, f32); FPDFPage_SetTrimBox(H, f32, f32, f32, f32); FPDFPage_SetBleedBox(H, f32, f32, f32, f32); FPDFPage_SetArtBox(H, f32, f32, f32, f32);
    FPDFAnnot_SetBorder(H, f32, f32, f32) -> c_int; EPDFAnnot_SetAction(H, H) -> c_int; EPDFAction_CreateURI(H, *const c_char) -> H; EPDFAction_CreateGoTo(H, H) -> H; EPDFDest_CreateXYZ(H, c_int, f32, c_int, f32, c_int, f32) -> H;
    EPDFBookmark_Create(H, *const u16) -> H; EPDFBookmark_AppendChild(H, H, *const u16) -> H; EPDFBookmark_SetDest(H, H, H) -> c_int; EPDFBookmark_SetTitle(H, *const u16) -> c_int; EPDFBookmark_Delete(H, H) -> c_int; EPDF_SetMetaText(H, *const c_char, *const u16) -> c_int;
    EPDFText_RedactInRect(H, *const f32, c_int, c_int) -> c_int; FPDFPageObj_CreateNewRect(f32, f32, f32, f32) -> H; FPDFPath_SetDrawMode(H, c_int, c_int) -> c_int; FPDFPath_GetDrawMode(H, *mut c_int, *mut c_int) -> c_int; FPDFPath_CountSegments(H) -> c_int; FPDFPath_GetPathSegment(H, c_int) -> H;
    FPDFPathSegment_GetPoint(H, *mut f32, *mut f32) -> c_int; FPDFPathSegment_GetType(H) -> c_int; FPDFPathSegment_GetClose(H) -> c_int;
    FPDFPageObj_GetFillColor(H, *mut u32, *mut u32, *mut u32, *mut u32) -> c_int; FPDFPageObj_SetFillColor(H, u32, u32, u32, u32) -> c_int; FPDFPageObj_GetStrokeColor(H, *mut u32, *mut u32, *mut u32, *mut u32) -> c_int; FPDFPageObj_SetStrokeColor(H, u32, u32, u32, u32) -> c_int; FPDFPageObj_GetStrokeWidth(H, *mut f32) -> c_int; FPDFPageObj_SetStrokeWidth(H, f32) -> c_int;
    EPDFImageObj_SetJpeg(*mut H, c_int, H, *const u8, usize) -> c_int; FPDFPageObj_HasTransparency(H) -> c_int; FPDFImageObj_GetBitmap(H) -> H; FPDFImageObj_GetImageDataRaw(H, H, c_ulong) -> c_ulong; FPDFImageObj_GetImageMetadata(H, H, *mut u32) -> c_int;
    FPDFBitmap_GetWidth(H) -> c_int; FPDFBitmap_GetHeight(H) -> c_int; FPDFBitmap_GetStride(H) -> c_int; FPDFBitmap_GetFormat(H) -> c_int;
    FPDFAnnot_GetLink(H) -> H; FPDFLink_GetAction(H) -> H; FPDFLink_GetDest(H, H) -> H; FPDFAction_GetDest(H, H) -> H; FPDFAction_GetURIPath(H, H, *mut u8, c_ulong) -> c_ulong;
    FPDF_ImportNPagesToOne(H, f32, f32, usize, usize) -> H; FPDFImageObj_GetImageFilterCount(H) -> c_int; FPDFImageObj_GetImagePixelSize(H, *mut u32, *mut u32) -> c_int; FPDFPageObj_SetIsActive(H, c_int) -> c_int;
    FPDFLink_LoadWebLinks(H) -> H; FPDFLink_CountWebLinks(H) -> c_int; FPDFLink_GetURL(H, c_int, *mut u16, c_int) -> c_int; FPDFLink_CountRects(H, c_int) -> c_int; FPDFLink_GetTextRange(H, c_int, *mut c_int, *mut c_int) -> c_int; FPDFLink_GetRect(H, c_int, c_int, *mut f64, *mut f64, *mut f64, *mut f64) -> c_int; FPDFLink_CloseWebLinks(H);
    FPDFTextObj_GetFontSize(H, *mut f32) -> c_int; FPDFTextObj_GetTextRenderMode(H) -> c_int; FPDFTextObj_SetTextRenderMode(H, c_int) -> c_int; FPDFTextObj_GetText(H, H, *mut u16, c_ulong) -> c_ulong; FPDFPageObj_CreateTextObj(H, H, f32) -> H; FPDFText_SetText(H, *const u16) -> c_int; FPDFText_SetCharcodes(H, *const u32, usize) -> c_int;
    FPDFText_LoadFont(H, *const u8, u32, c_int, c_int) -> H; FPDFFont_GetFlags(H) -> c_int; FPDFFont_GetWeight(H) -> c_int; FPDFFont_GetGlyphWidth(H, u32, f32, *mut f32) -> c_int; FPDFFont_GetGlyphPath(H, u32, f32) -> H; FPDFGlyphPath_CountGlyphSegments(H) -> c_int; FPDFGlyphPath_GetGlyphPathSegment(H, c_int) -> H;
}
static API: OnceLock<Api> = OnceLock::new();
/// Kitaplığı açar. PDFium tek iş parçacıklıdır: bundan sonra her çağrı aynı iş parçacığından yapılır.
pub fn open(p: &Path) -> Result<&'static Api, String> {
    if let Some(a) = API.get() { return Ok(a) }
    let a = start(p)?;
    Ok(API.get_or_init(|| a))
}
/// Kitaplığın ayrı dosyadaki bir kopyası. PDFium aynı anda tek iş parçacığında çalışır; birlikte okunan sayfaların her biri kendi kopyasını kullanır.
pub fn copy(p: &Path) -> Result<&'static Api, String> { Ok(Box::leak(Box::new(start(p)?))) }
fn start(p: &Path) -> Result<Api, String> {
    let mut a = Api::load(p)?;
    let c = Config { version: 2, fonts: std::ptr::null(), isolate: std::ptr::null_mut(), slot: 0, platform: std::ptr::null_mut(), renderer: 0 };
    unsafe { (a.FPDF_InitLibraryWithConfig)(&c as *const Config as *const c_void) };
    a.stream = unsafe { find_stream(&a) };
    Ok(a)
}
impl Api {
    /// Nesneyi yeni eklenmiş gibi gösterir; sayfa yazılırken yeni akışa girer.
    /// # Safety
    /// `o` yaşayan bir sayfa nesnesi olmalı.
    pub unsafe fn forget_stream(&self, o: H) { if self.stream > 0 { unsafe { *(o as *mut u8).add(self.stream).cast::<i32>() = -1 } } }
}
/// Alanın açık bir işlevi yoktur; açılışta, bilinen değerlerle denenip bulunur. Nesne 168 bayttır; ötesi okunursa program bazen açılışta çöker.
unsafe fn find_stream(m: &Api) -> usize {
    unsafe {
        let doc = (m.FPDF_CreateNewDocument)();
        let page = (m.FPDFPage_New)(doc, 0, 100.0, 100.0);
        let mut fit: Vec<usize> = (8..152).step_by(4).collect();
        for k in 0..3 {
            let p = (m.FPDFPageObj_CreateNewRect)(10.0, 10.0, 10.0, 10.0);
            (m.FPDFPath_SetDrawMode)(p, 1, 0);
            let is = |o: &usize, v: i32| (p as *const u8).add(*o).cast::<i32>().read() == v;
            fit.retain(|o| is(o, -1));
            (m.FPDFPage_InsertObject)(page, p);
            (m.FPDFPage_GenerateContent)(page);
            fit.retain(|o| is(o, k));
        }
        (m.FPDF_ClosePage)(page);
        (m.FPDF_CloseDocument)(doc);
        if fit.len() == 1 { fit[0] } else { 0 }
    }
}
