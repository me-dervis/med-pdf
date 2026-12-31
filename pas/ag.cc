/** Tesseract'ın ağını Rust'a tanıtır. Aynı dilin ağırlıkları bütün okuyucularda ortaktır. */
#include <map>
#include <mutex>
#include <string>
#include "lstmrecognizer.h"
#include "plumbing.h"
#include "lstm.h"
#include "fullyconnected.h"
#include "functions.h"
using namespace tesseract;
struct Tablo { const int8_t *w; const float *scale; int32_t out, inp; };
extern "C" { const void *ag_yap(const Tablo *t, const float *tanh, const float *logistic, bool vnni); void ag_calis(const void *a, const int8_t *x, int h, int w, uint32_t seed, float *out); }
namespace tesseract { extern bool (*medpdf_forward)(LSTMRecognizer *, const NetworkIO &, NetworkIO *); }
bool ag_vnni = true;
static void collect(Network *n, std::vector<Tablo> &t) {
  auto add = [&](const WeightMatrix &m) { if (m.int_mode_) t.push_back({m.wi_[0], m.scales_.data(), m.wi_.dim1(), m.wi_.dim2()}); };
  if (auto l = dynamic_cast<LSTM *>(n)) for (auto k : {LSTM::CI, LSTM::GI, LSTM::GF1, LSTM::GO}) add(l->gate_weights_[k]);
  if (auto f = dynamic_cast<FullyConnected *>(n)) add(f->weights_);
  if (auto p = dynamic_cast<Plumbing *>(n)) for (auto s : p->stack_) collect(s, t);
}
static std::mutex lock; static std::map<std::string, const void *> nets;
/** Kapanan okuyucunun adresi yeniden kullanılabilir; okuyucu açılıp kapanınca bilinenler unutulur. */
static thread_local std::map<LSTMRecognizer *, const void *> mine;
void ag_unut() { mine.clear(); }
/** Aynı yapıdaki iki dil karışmasın diye ağırlıkların özeti de addadır. */
static const void *net(LSTMRecognizer *r) {
  auto m = mine.find(r); if (m != mine.end()) return m->second;
  std::vector<Tablo> t; collect(r->network_, t);
  std::string spec = r->network_->spec(); auto cut = spec.find("Lf", spec.rfind("Lrx96") == std::string::npos ? 0 : spec.rfind("Lrx96"));
  bool ok = spec.find(",0,1[C3,3Ft16]Mp3,3TxyLfys64Lfx96RxLrx96Lfx") != std::string::npos && cut != std::string::npos && t.size() == 18;
  const void *a = nullptr;
  if (ok) {
    uint64_t h = 1469598103934665603u; for (auto &q : t) for (int i = 0; i < q.out * q.inp; i++) h = (h ^ (uint8_t)q.w[i]) * 1099511628211u;
    std::lock_guard<std::mutex> g(lock); auto &s = nets[spec + std::to_string(h)]; if (!s) s = ag_yap(t.data(), TanhTable, LogisticTable, ag_vnni); a = s;
  }
  return mine[r] = a;
}
static bool forward(LSTMRecognizer *r, const NetworkIO &in, NetworkIO *out) {
  auto a = net(r); auto &m = in.stride_map();
  if (!a || !in.int_mode() || m.Size(FD_BATCH) != 1 || in.NumFeatures() != 1 || m.Size(FD_WIDTH) < 3) return false;
  StrideMap s = m; s.ScaleXY(3, 3); s.TransposeXY(); s.ReduceWidthTo1(); s.TransposeXY();
  out->ResizeToMap(false, s, r->network_->NumOutputs());
  TRand rand = r->randomizer_; auto seed = (uint32_t)rand.e.__x_;
  ag_calis(a, in.i_[0], m.Size(FD_HEIGHT), m.Size(FD_WIDTH), seed, out->f_[0]);
  return true;
}
void ag_bagla() { medpdf_forward = forward; }
extern "C" void ag_bagla_c() { ag_bagla(); }
