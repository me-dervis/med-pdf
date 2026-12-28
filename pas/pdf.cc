/** PDFium'un Rust'a açılan kapısı. PDFium iş parçacıklarıyla çalışamaz; bu yüzden birkaç bağımsız kopyası yüklenir ve her birini aynı anda tek iş parçacığı kullanır. */
#define NOMINMAX
#include <windows.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fpdfview.h>
#include <fpdf_edit.h>
#include <fpdf_formfill.h>
#define API(X) X(FPDF_InitLibraryWithConfig) X(FPDF_LoadCustomDocument) X(FPDF_CloseDocument) X(FPDF_LoadPage) X(FPDF_ClosePage) X(FPDF_GetPageWidthF) X(FPDF_GetPageHeightF) \
  X(FPDFBitmap_CreateEx) X(FPDFBitmap_FillRect) X(FPDFBitmap_Destroy) X(FPDF_RenderPageBitmap) X(FPDF_FFLDraw) X(FPDF_DeviceToPage) X(FPDFPage_CountObjects) X(FPDFPage_GetObject) X(FPDFPageObj_Transform) X(FPDFPage_GenerateContent) \
  X(FPDFDOC_InitFormFillEnvironment) X(FPDFDOC_ExitFormFillEnvironment) X(FORM_OnAfterLoadPage) X(FORM_OnBeforeClosePage)
struct Pdf {
#define X(n) decltype(&n) n##_;
  API(X)
#undef X
};
struct Belge { Pdf *m; FPDF_DOCUMENT doc; FPDF_FORMHANDLE form = nullptr; FPDF_FORMFILLINFO info{}; FPDF_FILEACCESS access{}; const uint8_t *data; size_t size; double read = 0; };
static int round_(double x) { return (int)std::floor(x + 0.5); }
struct Sayfa { Belge *d; FPDF_PAGE p; Sayfa(Belge *d, int i) : d(d), p(d->m->FPDF_LoadPage_(d->doc, i)) { if (p && d->form) d->m->FORM_OnAfterLoadPage_(p, d->form); } ~Sayfa() { if (!p) return; if (d->form) d->m->FORM_OnBeforeClosePage_(p, d->form); d->m->FPDF_ClosePage_(p); } };
extern "C" {
Pdf *pdf_yukle(const wchar_t *path) {
  auto h = LoadLibraryExW(path, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32); if (!h) return nullptr;
  auto m = new Pdf;
#define X(n) m->n##_ = (decltype(&n))(void *)GetProcAddress(h, #n); if (!m->n##_) { delete m; return nullptr; }
  API(X)
#undef X
  FPDF_LIBRARY_CONFIG c{}; c.version = 2; m->FPDF_InitLibraryWithConfig_(&c);
  return m;
}
void pdf_kapat(Belge *d) { if (d->form) d->m->FPDFDOC_ExitFormFillEnvironment_(d->form); if (d->doc) d->m->FPDF_CloseDocument_(d->doc); delete d; }
/** `form`: form kutuları da çizilecek. */
Belge *pdf_ac(Pdf *m, const uint8_t *data, size_t size, const char *password, bool form) {
  auto d = new Belge; d->m = m; d->data = data; d->size = size;
  d->access.m_FileLen = (unsigned long)size; d->access.m_Param = d;
  d->access.m_GetBlock = [](void *u, unsigned long at, unsigned char *to, unsigned long len) -> int { auto d = (Belge *)u; if ((size_t)at + len > d->size) return 0; memcpy(to, d->data + at, len); d->read += len; return 1; };
  d->doc = m->FPDF_LoadCustomDocument_(&d->access, password);
  if (!d->doc) { pdf_kapat(d); return nullptr; }
  if (form) {
    auto f = &d->info; f->version = 1;
    f->FFI_Invalidate = [](FPDF_FORMFILLINFO *, FPDF_PAGE, double, double, double, double) {};
    f->FFI_OutputSelectedRect = [](FPDF_FORMFILLINFO *, FPDF_PAGE, double, double, double, double) {};
    f->FFI_SetCursor = [](FPDF_FORMFILLINFO *, int) {};
    f->FFI_SetTimer = [](FPDF_FORMFILLINFO *, int, TimerCallback) { return 0; };
    f->FFI_KillTimer = [](FPDF_FORMFILLINFO *, int) {};
    f->FFI_GetLocalTime = [](FPDF_FORMFILLINFO *) { return FPDF_SYSTEMTIME{}; };
    f->FFI_OnChange = [](FPDF_FORMFILLINFO *) {};
    f->FFI_GetPage = [](FPDF_FORMFILLINFO *, FPDF_DOCUMENT, int) -> FPDF_PAGE { return nullptr; };
    f->FFI_GetCurrentPage = [](FPDF_FORMFILLINFO *, FPDF_DOCUMENT) -> FPDF_PAGE { return nullptr; };
    f->FFI_GetRotation = [](FPDF_FORMFILLINFO *, FPDF_PAGE) { return 0; };
    f->FFI_ExecuteNamedAction = [](FPDF_FORMFILLINFO *, FPDF_BYTESTRING) {};
    f->FFI_SetTextFieldFocus = [](FPDF_FORMFILLINFO *, FPDF_WIDESTRING, FPDF_DWORD, FPDF_BOOL) {};
    f->FFI_DoURIAction = [](FPDF_FORMFILLINFO *, FPDF_BYTESTRING) {};
    f->FFI_DoGoToAction = [](FPDF_FORMFILLINFO *, int, int, float *, int) {};
    d->form = m->FPDFDOC_InitFormFillEnvironment_(d->doc, f);
  }
  return d;
}
/** Belge açık kaldıkça bellekte biriken veri. */
double pdf_okunan(const Belge *d) { return d->read; }
bool pdf_boy(Belge *d, int page, double *w, double *h) { Sayfa s(d, page); if (!s.p) return false; *w = d->m->FPDF_GetPageWidthF_(s.p); *h = d->m->FPDF_GetPageHeightF_(s.p); return true; }
/** Eğri taranmış sayfayı ortası çevresinde düzeltir. */
bool pdf_dondur(Belge *d, int page, double angle) {
  Sayfa s(d, page); if (!s.p) return false; auto m = d->m; const double K = 100;
  double w = m->FPDF_GetPageWidthF_(s.p), h = m->FPDF_GetPageHeightF_(s.p), cx = 0, cy = 0;
  m->FPDF_DeviceToPage_(s.p, 0, 0, round_(w * K), round_(h * K), 0, round_(w / 2 * K), round_(h / 2 * K), &cx, &cy);
  double a = -angle * 3.141592653589793 / 180, c = std::cos(a), n = std::sin(a);
  for (int i = 0, k = m->FPDFPage_CountObjects_(s.p); i < k; i++) m->FPDFPageObj_Transform_(m->FPDFPage_GetObject_(s.p, i), c, n, -n, c, cx - cx * c + cy * n, cy - cx * n - cy * c);
  return m->FPDFPage_GenerateContent_(s.p);
}
/** Sayfayı `at`in verdiği belleğe, dört baytlık noktalarla çizer. */
bool pdf_ciz(Belge *d, int page, double scale, bool bare, uint8_t *(*at)(void *, int, int), void *to) {
  Sayfa s(d, page); if (!s.p) return false; auto m = d->m;
  double pw = m->FPDF_GetPageWidthF_(s.p), ph = m->FPDF_GetPageHeightF_(s.p), k = std::fmin(scale, std::sqrt(40e6 / std::fmax(pw * ph, 1)));
  int w = std::max(1, round_(pw * k)), h = std::max(1, round_(ph * k)), flags = 0x810 | (bare ? 0 : 1);
  auto b = m->FPDFBitmap_CreateEx_(w, h, FPDFBitmap_BGRA, at(to, w, h), w * 4); if (!b) return false;
  m->FPDFBitmap_FillRect_(b, 0, 0, w, h, 0xffffffff);
  m->FPDF_RenderPageBitmap_(b, s.p, 0, 0, w, h, 0, flags);
  if (d->form && !bare) m->FPDF_FFLDraw_(d->form, b, s.p, 0, 0, w, h, 0, flags);
  m->FPDFBitmap_Destroy_(b);
  return true;
}
}
