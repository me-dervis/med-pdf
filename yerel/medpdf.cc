/**
 * MED-PDF-RUST yerel motoru: PDFium'u ve Rust'la yazılmış tarama hattını Node'a bağlar.
 *
 * Uygulamanın kodu WebAssembly'nin 32 bitlik adreslerine göre yazılmıştır. JS'in küçük belleği bir ArrayBuffer'dır ("masa");
 * masanın içindeki adresler JS'te 0'dan başlayan sayılardır, PDFium'un verdiği tanıtıcılar ise gerçek 64 bit adreslerdir.
 */
#include <windows.h>
#include <node_api.h>
#include <cstdint>
#include <cstring>
#include <map>
#include <set>
#include <memory>
#include <string>
#include <vector>
#include <fpdfview.h>
#include <fpdf_annot.h>
#include <fpdf_attachment.h>
#include <fpdf_doc.h>
#include <fpdf_edit.h>
#include <fpdf_ext.h>
#include <fpdf_flatten.h>
#include <fpdf_formfill.h>
#include <fpdf_ppo.h>
#include <fpdf_save.h>
#include <fpdf_searchex.h>
#include <fpdf_signature.h>
#include <fpdf_structtree.h>
#include <fpdf_text.h>
#include <fpdf_transformpage.h>
#include <fpdf_png.h>
#include <fpdf_jpeg.h>
#include <fpdf_catalog.h>
#include <fpdf_thumbnail.h>
#include <fpdf_javascript.h>
#include <epdf_action.h>
#include <epdf_font.h>
#include <epdf_form.h>
#include <epdf_named_pages.h>
#include <epdf_pieceinfo.h>
#include <epdf_redact.h>
#include <epdf_signature.h>
#include <epdf_text.h>
#include <allheaders.h>

/** Node işlevleri çalışan programdan alınır; program adı node.exe olmak zorunda değildir. */
#define API(X) X(create_function) X(set_named_property) X(get_cb_info) X(get_value_double) X(create_double) X(get_boolean) \
  X(get_value_string_utf8) X(create_string_utf8) X(get_arraybuffer_info) X(create_reference) X(delete_reference) X(get_typedarray_info) \
  X(create_arraybuffer) X(create_typedarray) X(throw_error) X(wrap) X(unwrap) X(get_null) X(get_value_bool) X(typeof) X(create_external) X(get_value_external) X(create_array) X(set_element)
struct Node {
#define X(n) decltype(&napi_##n) n;
  API(X)
#undef X
} N;

static uint8_t *desk = nullptr; static double deskSize = 0; static napi_ref deskRef = nullptr;
static double num(napi_env e, napi_value v) {
  double d = 0;
  if (N.get_value_double(e, v, &d) != napi_ok) { bool b = false; if (N.get_value_bool(e, v, &b) == napi_ok) d = b; }
  return d;
}
/** 32 bit sayılar iki yönde de taşarak dönüşür; 0xffffffff renk olarak da -1 olarak da gelebilir. */
static int64_t whole(napi_env e, napi_value v) { return (int64_t)num(e, v); }
static void *ptr(napi_env e, napi_value v) {
  double d = num(e, v);
  return d <= 0 ? nullptr : d < deskSize ? desk + (size_t)d : (void *)(uintptr_t)d;
}
static napi_value val(napi_env e, double d) { napi_value r; N.create_double(e, d, &r); return r; }
static napi_value yes(napi_env e, bool b) { napi_value r; N.get_boolean(e, b, &r); return r; }
static napi_value at(napi_env e, const void *p) {
  auto u = (const uint8_t *)p;
  return val(e, desk && u >= desk && u < desk + (size_t)deskSize ? (double)(u - desk) : (double)(uintptr_t)p);
}
struct Str {
  std::string s;
  Str(napi_env e, napi_value v) { size_t n = 0; if (N.get_value_string_utf8(e, v, nullptr, 0, &n) == napi_ok) { s.resize(n + 1); N.get_value_string_utf8(e, v, &s[0], n + 1, &n); s.resize(n); } }
  const char *c() const { return s.c_str(); }
};
static napi_value array(napi_env e, const uint8_t *from, size_t n) {
  void *to; napi_value b, r;
  if (N.create_arraybuffer(e, n, &to, &b) != napi_ok) { N.throw_error(e, "FAILED", "Bellek yetersiz."); return nullptr; }
  if (n) memcpy(to, from, n);
  N.create_typedarray(e, napi_uint8_array, n, b, 0, &r);
  return r;
}
static bool bytes(napi_env e, napi_value v, uint8_t **p, size_t *n) { return N.get_typedarray_info(e, v, nullptr, n, (void **)p, nullptr, nullptr) == napi_ok; }
#define ARGS(k) napi_value a[k]; size_t n = k; void *self = nullptr; N.get_cb_info(e, i, &n, a, nullptr, &self)
#define FN(name) static napi_value name(napi_env e, napi_callback_info i)

#include "baglar.inc"

// --- başlatma, form ortamı

static void findStream(); static int streamAt;
FN(start) {
  ARGS(1);
  void *p; size_t size;
  if (desk || N.get_arraybuffer_info(e, a[0], &p, &size) != napi_ok) return nullptr;
  desk = (uint8_t *)p; deskSize = (double)size; N.create_reference(e, a[0], 1, &deskRef);
  setMsgSeverity(L_SEVERITY_NONE);
  FPDF_LIBRARY_CONFIG c{}; c.version = 2;
  FPDF_InitLibraryWithConfig(&c);
  findStream();
  return val(e, streamAt);
}
FN(openForm) {
  auto f = new FPDF_FORMFILLINFO{};
  f->version = 1;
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
  return val(e, (double)(uintptr_t)f);
}
FN(closeForm) { ARGS(1); delete (FPDF_FORMFILLINFO *)ptr(e, a[0]); return nullptr; }
static std::map<void *, FPDF_DOCUMENT> owners;
FN(initForm) {
  ARGS(2);
  auto doc = (FPDF_DOCUMENT)ptr(e, a[0]);
  auto f = FPDFDOC_InitFormFillEnvironment(doc, (FPDF_FORMFILLINFO *)ptr(e, a[1]));
  if (f) owners[f] = doc;
  return at(e, f);
}
FN(exitForm) { ARGS(1); auto f = (FPDF_FORMHANDLE)ptr(e, a[0]); owners.erase(f); FPDFDOC_ExitFormFillEnvironment(f); return nullptr; }

/** Alanın değerini yazar. Onay kutularında "Off" işareti kaldırır, başka her değer bu kutuyu işaretler. */
FN(setField) {
  ARGS(3);
  auto it = owners.find(ptr(e, a[0]));
  auto annot = (FPDF_ANNOTATION)ptr(e, a[1]);
  auto text = (FPDF_WIDESTRING)ptr(e, a[2]);
  if (it == owners.end() || !annot || !text) return yes(e, false);
  auto doc = it->second;
  auto id = EPDFAnnot_GetObjectNumber(annot);
  auto model = id > 0 ? EPDFForm_LoadModel(doc) : nullptr;
  if (!model) return yes(e, false);
  int family = 0; uint32_t field = 0; std::string on;
  for (int f = 0; f < EPDFForm_CountFields(model) && !field; f++)
    for (int w = 0; w < EPDFForm_CountFieldWidgets(model, f); w++)
      if (EPDFForm_GetFieldWidgetObjNum(model, f, w) == (uint32_t)id) {
        field = EPDFForm_GetFieldObjNum(model, f); family = EPDFForm_GetFieldFamily(model, f);
        auto len = EPDFForm_GetFieldWidgetOnState(model, f, w, nullptr, 0);
        if (len > 1) { on.resize(len); EPDFForm_GetFieldWidgetOnState(model, f, w, &on[0], len); on.resize(len - 1); }
        break;
      }
  EPDFForm_CloseModel(model);
  if (!field) return yes(e, false);
  unsigned long changed = 0;
  if (family == EPDF_FORMFIELD_FAMILY_CHECKBOX || family == EPDF_FORMFIELD_FAMILY_RADIO) {
    bool off = text[0] == 'O' && text[1] == 'f' && text[2] == 'f' && !text[3];
    return yes(e, EPDFForm_SetToggle(doc, field, off ? nullptr : on.c_str(), nullptr, 0, &changed));
  }
  if (family == EPDF_FORMFIELD_FAMILY_TEXT) return yes(e, EPDFForm_SetTextValue(doc, field, text, nullptr, 0, &changed));
  if (family == EPDF_FORMFIELD_FAMILY_COMBOBOX || family == EPDF_FORMFIELD_FAMILY_LISTBOX)
    return yes(e, EPDFForm_SetChoiceValues(doc, field, &text, text[0] ? 1 : 0, nullptr, 0, &changed));
  return yes(e, false);
}

/**
 * Bu PDFium, araya konan nesneyi sayfanın sonuna eklenen ayrı bir akışa yazar; kaydedilince sıra bozulur.
 * Araya nesne konmuş sayfada, kayıttan önce bütün nesneler kendi sırasıyla yeniden dizilir ve tek akışa yazılır.
 */
static std::set<FPDF_PAGE> shuffled;
/** Nesnenin hangi akıştan geldiğini tutan alanın yeri. Açık bir işlevi yoktur; açılışta, bilinen değerlerle denenip bulunur. */
static void findStream() {
  auto doc = FPDF_CreateNewDocument(); auto page = FPDFPage_New(doc, 0, 100, 100);
  std::vector<int> fit; for (int o = 8; o < 152; o += 4) fit.push_back(o);
  auto keep = [&](FPDF_PAGEOBJECT p, int value) { std::vector<int> next; for (int o : fit) if (*(int32_t *)((char *)p + o) == value) next.push_back(o); fit = next; };
  for (int k = 0; k < 3; k++) {
    auto p = FPDFPageObj_CreateNewRect(10, 10, 10, 10); FPDFPath_SetDrawMode(p, 1, false);
    keep(p, -1); FPDFPage_InsertObject(page, p); FPDFPage_GenerateContent(page); keep(p, k);
  }
  FPDF_ClosePage(page); FPDF_CloseDocument(doc);
  if (fit.size() == 1) streamAt = fit[0];
}
FN(insertAt) {
  ARGS(3);
  auto page = (FPDF_PAGE)ptr(e, a[0]); auto index = (size_t)whole(e, a[2]);
  if ((int)index < FPDFPage_CountObjects(page)) shuffled.insert(page);
  return yes(e, FPDFPage_InsertObjectAtIndex(page, (FPDF_PAGEOBJECT)ptr(e, a[1]), index));
}
FN(generate) {
  ARGS(1);
  auto page = (FPDF_PAGE)ptr(e, a[0]);
  if (shuffled.erase(page)) {
    std::vector<FPDF_PAGEOBJECT> list;
    for (int k = 0, n = FPDFPage_CountObjects(page); k < n; k++) list.push_back(FPDFPage_GetObject(page, k));
    for (auto o : list) FPDFPage_RemoveObject(page, o); // eski akışlar boşalsın diye
    for (auto o : list) { if (streamAt) *(int32_t *)((char *)o + streamAt) = -1; FPDFPage_InsertObject(page, o); }
  }
  return yes(e, FPDFPage_GenerateContent(page));
}
FN(closePage) { ARGS(1); auto page = (FPDF_PAGE)ptr(e, a[0]); shuffled.erase(page); FPDF_ClosePage(page); return nullptr; }

// --- dosya okuma ve yazma: PDFium baytları JS'e uğramadan alır

struct Source { FPDF_FILEACCESS access{}; const uint8_t *data; size_t size; double read = 0; napi_ref ref; };
FN(openSource) {
  ARGS(1);
  uint8_t *p; size_t size;
  if (!bytes(e, a[0], &p, &size)) return val(e, 0);
  auto s = new Source; s->data = p; s->size = size; N.create_reference(e, a[0], 1, &s->ref);
  s->access.m_FileLen = (unsigned long)size; s->access.m_Param = s;
  s->access.m_GetBlock = [](void *u, unsigned long at, unsigned char *to, unsigned long len) -> int {
    auto s = (Source *)u;
    if ((size_t)at + len > s->size) return 0;
    memcpy(to, s->data + at, len); s->read += len;
    return 1;
  };
  return val(e, (double)(uintptr_t)s);
}
FN(sourceRead) { ARGS(1); auto s = (Source *)ptr(e, a[0]); return val(e, s ? s->read : 0); }
FN(closeSource) { ARGS(1); auto s = (Source *)ptr(e, a[0]); if (s) { N.delete_reference(e, s->ref); delete s; } return nullptr; }

struct Sink { FPDF_FILEWRITE write{}; const uint8_t *known; size_t length, seen = 0; std::vector<std::vector<uint8_t>> parts; size_t size = 0; };
FN(openSink) {
  ARGS(1);
  auto s = new Sink; uint8_t *p = nullptr;
  s->length = 0; bytes(e, a[0], &p, &s->length); s->known = p; s->write.version = 1;
  s->write.WriteBlock = [](FPDF_FILEWRITE *u, const void *from, unsigned long len) -> int {
    auto s = (Sink *)u; auto b = (const uint8_t *)from;
    size_t old = std::min<size_t>(len, s->length - s->seen);
    if (old && memcmp(b, s->known + s->seen, old)) return 0;
    s->seen += old; s->size += len - old;
    for (size_t k = old; k < len;) {
      if (s->parts.empty() || s->parts.back().size() == s->parts.back().capacity()) { s->parts.emplace_back(); s->parts.back().reserve(16u << 20); }
      auto &part = s->parts.back(); size_t m = std::min<size_t>(len - k, part.capacity() - part.size());
      part.insert(part.end(), b + k, b + k + m); k += m;
    }
    return 1;
  };
  return val(e, (double)(uintptr_t)s);
}
/** İkinci değer doğruysa yazılanı verir; her durumda kapatır. */
FN(closeSink) {
  ARGS(2);
  std::unique_ptr<Sink> s((Sink *)ptr(e, a[0])); bool ok = false; N.get_value_bool(e, a[1], &ok);
  napi_value r;
  if (!ok || !s || s->seen < s->length) { N.get_null(e, &r); return r; }
  void *to; napi_value b;
  if (N.create_arraybuffer(e, s->size, &to, &b) != napi_ok) { N.throw_error(e, "FAILED", "Bellek yetersiz."); return nullptr; }
  size_t o = 0;
  for (auto &part : s->parts) { memcpy((uint8_t *)to + o, part.data(), part.size()); o += part.size(); std::vector<uint8_t>().swap(part); }
  N.create_typedarray(e, napi_uint8_array, s->size, b, 0, &r);
  return r;
}
FN(copy) { ARGS(2); auto p = (const uint8_t *)ptr(e, a[0]); return array(e, p, p ? (size_t)num(e, a[1]) : 0); }

// --- tarama hattı: Rust (pas/). Sayfalar Rust'ın iş parçacıklarında okunur; biten sayfa buradan alınır.

extern "C" {
void tess_dil(const char *lang, const char *data, size_t size);
void *oturum_ac(const wchar_t *libs, const uint8_t *data, size_t size, const char *password, const char *langs, const char *names, const double *sizes, size_t count, bool bare, int team);
void oturum_is(const void *o, int kind, int page, bool deskew, const uint8_t *raw, size_t size, int font);
void *oturum_al(const void *o, size_t *at); void oturum_birak(void *e); void oturum_kapat(void *o); void oturum_cokme(int n);
}
void ag_bagla();
struct Tarama { void *o; napi_ref ref; };
FN(taramaDil) { ARGS(2); uint8_t *p; size_t size; if (bytes(e, a[1], &p, &size)) tess_dil(Str(e, a[0]).c(), (const char *)p, size); return nullptr; }
/** PDFium kopyaları (satır satır yol), belge, parola, diller, yazı tipi adları, harf ölçüleri, notsuz mu, iş parçacığı sayısı. */
FN(taramaAc) {
  ARGS(8);
  uint8_t *p, *q; size_t size, count; Str libs(e, a[0]);
  if (!bytes(e, a[1], &p, &size) || !bytes(e, a[5], &q, &count)) return val(e, 0);
  std::wstring w(MultiByteToWideChar(CP_UTF8, 0, libs.c(), -1, nullptr, 0), 0); MultiByteToWideChar(CP_UTF8, 0, libs.c(), -1, &w[0], (int)w.size());
  for (auto &c : w) if (c == '\n') c = 0;
  w += L'\0'; ag_bagla();
  bool bare = false; N.get_value_bool(e, a[6], &bare);
  auto o = oturum_ac(w.c_str(), p, size, Str(e, a[2]).c(), Str(e, a[3]).c(), Str(e, a[4]).c(), (const double *)q, count, bare, (int)num(e, a[7]));
  if (!o) return val(e, 0);
  auto t = new Tarama{o, nullptr}; N.create_reference(e, a[1], 1, &t->ref);
  return val(e, (double)(uintptr_t)t);
}
FN(taramaIs) {
  ARGS(6); auto t = (Tarama *)ptr(e, a[0]); uint8_t *p = nullptr; size_t size = 0; bool deskew = false;
  if (!bytes(e, a[4], &p, &size)) size = 0;
  N.get_value_bool(e, a[3], &deskew); oturum_is(t->o, (int)num(e, a[1]), (int)num(e, a[2]), deskew, p, size, (int)num(e, a[5])); return nullptr;
}
/** Sıradaki sonuç: [sayfa, durum, veri, resim]; yoksa boş. */
FN(taramaAl) {
  ARGS(1); size_t at[6]; napi_value r; auto x = oturum_al(((Tarama *)ptr(e, a[0]))->o, at);
  if (!x) { N.get_null(e, &r); return r; }
  N.create_array(e, &r);
  napi_value v[] = {val(e, (double)at[0]), val(e, (double)at[1]), array(e, (uint8_t *)at[2], at[3]), array(e, (uint8_t *)at[4], at[5])};
  for (int k = 0; k < 4; k++) N.set_element(e, r, k, v[k]);
  oturum_birak(x); return r;
}
FN(taramaKapat) { ARGS(1); auto t = (Tarama *)ptr(e, a[0]); oturum_kapat(t->o); N.delete_reference(e, t->ref); delete t; return nullptr; }
FN(taramaCokme) { ARGS(1); oturum_cokme((int)num(e, a[0])); return nullptr; }

extern "C" __declspec(dllexport) napi_value napi_register_module_v1(napi_env e, napi_value out) {
  auto host = GetModuleHandleW(nullptr);
#define X(n) N.n = (decltype(&napi_##n))(void *)GetProcAddress(host, "napi_" #n); if (!N.n) return nullptr;
  API(X)
#undef X
  auto add = [&](const char *name, napi_callback f) { napi_value v; N.create_function(e, name, NAPI_AUTO_LENGTH, f, nullptr, &v); N.set_named_property(e, out, name, v); };
  for (auto &t : TABLE) add(t.n, t.f);
#define A(n) add(#n, n);
  A(start) A(openForm) A(closeForm) A(initForm) A(exitForm) A(setField) A(insertAt) A(generate) A(closePage) A(openSource) A(sourceRead) A(closeSource) A(openSink) A(closeSink) A(copy)
  A(taramaDil) A(taramaAc) A(taramaIs) A(taramaAl) A(taramaKapat) A(taramaCokme)
  return out;
}
