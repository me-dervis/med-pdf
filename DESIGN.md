# MED-PDF tasarım kuralları

**Fikir:** Sessiz bir çalışma masası. Yüzeyler nötr; yeşil yalnızca seçili olanı ve ana işi gösterir. Renkli tek yer, aracın ailesini tanıtan simgedir.

## Renk
| Rol | Açık | Koyu |
|---|---|---|
| Zemin | #f3f5f4 | #1c1f20 |
| Panel | #ffffff | #25292a |
| Yazı | #1d2523 | #dde1de |
| İkincil yazı | #55615d | #a5adaa |
| Ayraç | #dde2df | #363c3d |
| Alan kenarı | #84908b | #737d7a |
| Yeşil (ara renk) | #1f6b4f | #93c7ad |
| Seçili zemini | #e4efe9 | #2f3d37 |
| Hata | #b3341f | #eda08c |

Koyu temada saf siyah ve saf beyaz yok. Araç aileleri: yeşil, mavi, kiremit, sarı, mor, gri; hepsi aynı açıklıkta.

## Yazı
Commissioner Variable (Türkçe harfleri tam). 13, 14, 16, 20, 26 px. Ağırlık 400, 500, 600.

## Ölçü
4 px katları. Düğme 34 px, köşe 8 px; pencere 12 px; küçük öge 6 px. Gölge yalnızca sayfada ve açılan pencerelerde.

## Hareket
Yalnızca basma ve açılmaya yanıt, 120 ms. `prefers-reduced-motion` varsa yok.

## Yerleşim
- Başlangıç: solda Araçlar, Son dosyalar, Tercihler; ortada simgeli araç ızgarası, grup süzgeci ve arama.
- Belge: üstte sekmeler, altında tek araç çubuğu, solda sayfalar, ortada belge.

## PDF Düzenle

Sağ üstteki tek dolu düğme "PDF Düzenle"dir. Kipteyken yan panelin yerini düzenleme paneli alır. Kutular ince kesik çizgi, seçili kutu düz ara renk çizgisiyle gösterilir; belge hep beyaz kâğıt üstünde kalır. Taranmış sayfada açıklama ve ilerleme, sayfanın üstündeki tek çubukta durur.
