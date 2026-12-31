/** Tesseract'ın Rust'a açılan kapısı. Hatada yanlış döner; özel durum Rust'a geçmez. */
#include <climits>
#include <cstdint>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include <tesseract/baseapi.h>
#include <allheaders.h>
using namespace tesseract;
namespace tesseract { extern thread_local Pix *medpdf_image; }
void ag_unut();
static std::map<std::string, std::vector<char>> models; static std::mutex lock;
struct Kutu { int32_t x0, y0, x1, y1; };
#define TRY(...) try { __VA_ARGS__ } catch (...) { return false; }
extern "C" {
void tess_dil(const char *lang, const char *data, size_t size) { std::lock_guard<std::mutex> g(lock); auto &m = models[std::string(lang) + ".traineddata"]; if (m.empty()) m.assign(data, data + size); }
void *tess_ac(const char *langs) {
  try {
    // Açılış ortak ayarlara yazar.
    std::lock_guard<std::mutex> g(lock); ag_unut();
    auto t = std::make_unique<TessBaseAPI>();
    std::vector<std::string> keys{"debug_file"}, values{"nul"};
    int bad = t->Init("", 0, langs, OEM_LSTM_ONLY, nullptr, 0, &keys, &values, false, [](const char *name, std::vector<char> *out) {
      std::string f(name); auto at = f.find_last_of("/\\"); auto m = models.find(at == std::string::npos ? f : f.substr(at + 1));
      if (m == models.end()) return false;
      *out = m->second; return true;
    });
    return bad ? nullptr : t.release();
  } catch (...) { return nullptr; }
}
void tess_kapat(TessBaseAPI *t) { try { std::lock_guard<std::mutex> g(lock); ag_unut(); delete t; } catch (...) {} }
bool tess_ayar(TessBaseAPI *t, const char *k, const char *v) { TRY(return t && t->SetVariable(k, v);) }
void tess_mod(TessBaseAPI *t, int mode) { if (t) t->SetPageSegMode((PageSegMode)mode); }
bool tess_resim(TessBaseAPI *t, const uint8_t *p, int w, int h) {
  Pix *pix = pixCreateNoInit(w, h, 8); if (!pix) return false;
  pixSetResolution(pix, 0, 0);
  auto data = pixGetData(pix); int line = pixGetWpl(pix);
  // Leptonica dört baytı ters sırada tutar.
  for (int y = 0; y < h; y++) { auto to = data + (size_t)y * line; auto from = p + (size_t)y * w; int x = 0; for (; x + 4 <= w; x += 4) { uint32_t v; memcpy(&v, from + x, 4); to[x / 4] = __builtin_bswap32(v); } for (; x < w; x++) SET_DATA_BYTE(to, x, from[x]); }
  bool ok = false;
  try { medpdf_image = pix; ok = !t->SetImageFile(1, 0); } catch (...) {}
  medpdf_image = nullptr; pixDestroy(&pix);
  return ok;
}
void tess_alan(TessBaseAPI *t, int x, int y, int w, int h) { t->SetRectangle(x, y, w, h); }
bool tess_egim(TessBaseAPI *t, double *slope) { TRY(t->FindLines(); *slope = t->GetGradient(); return true;) }
/** Okur; satır, sözcük ve harfleri sırayla bildirir. Sıra ve süzme GetJSONText ile aynıdır. */
bool tess_oku(TessBaseAPI *t, void *to, void (*line)(void *, const Kutu *), void (*word)(void *, const Kutu *, int, const char *, size_t), void (*sign)(void *, const Kutu *, int, const char *, size_t)) {
  TRY(
    if (t->Recognize(nullptr) < 0) return false;
    std::unique_ptr<ResultIterator> it(t->GetIterator()); if (!it) return true;
    auto say = [&](auto f, PageIteratorLevel k) { Kutu b{}; it->BoundingBox(k, &b.x0, &b.y0, &b.x1, &b.y1); std::unique_ptr<char[]> s(it->GetUTF8Text(k)); f(to, &b, (int)it->Confidence(k), s ? s.get() : "", s ? strlen(s.get()) : 0); };
    while (!it->Empty(RIL_BLOCK)) {
      if (it->Empty(RIL_WORD)) { it->Next(RIL_WORD); continue; }
      if (it->IsAtBeginningOf(RIL_BLOCK) && !PTIsTextType(it->BlockType())) { it->Next(RIL_BLOCK); continue; }
      if (it->IsAtBeginningOf(RIL_TEXTLINE)) { Kutu b{}; it->Baseline(RIL_TEXTLINE, &b.x0, &b.y0, &b.x1, &b.y1); line(to, &b); }
      say(word, RIL_WORD);
      do { say(sign, RIL_SYMBOL); it->Next(RIL_SYMBOL); } while (!it->Empty(RIL_BLOCK) && !it->IsAtBeginningOf(RIL_WORD));
    }
    return true;
  )
}
}
