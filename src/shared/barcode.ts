/** Karekod ve Code 128. Sonuç, verilen alana sığan siyah dikdörtgenlerdir. */
import qrcode from 'qrcode-generator'
import type { Rect } from './types'

const WIDTHS = '212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232'
export function code128(text: string): number[] {
  if (![...text].every((c) => c >= ' ' && c <= '~')) throw new Error('Çizgi barkoda yalnızca İngilizce harf, rakam ve işaret yazılabilir. Türkçe harf için karekod seç.')
  if (text.length > 60) throw new Error('Çizgi barkod için metin çok uzun; karekod seç.')
  const digits = /^(\d\d)+$/.test(text)
  const codes = digits ? [105, ...text.match(/\d\d/g)!.map(Number)] : [104, ...[...text].map((c) => c.charCodeAt(0) - 32)]
  codes.push(codes.reduce((s, v, i) => s + v * Math.max(1, i), 0) % 103)
  return [...codes.flatMap((c) => [...WIDTHS.slice(c * 6, c * 6 + 6)].map(Number)), 2, 3, 3, 1, 1, 1, 2]
}
export function bars(kind: 'qr' | 'code128', text: string, area: Rect): Rect[] {
  if (kind === 'code128') {
    const w = code128(text)
    const unit = area.w / (w.reduce((a, b) => a + b, 0) + 20)
    let x = area.x + 10 * unit
    return w.flatMap((n, i) => { const r = { x, y: area.y + area.h * 0.05, w: n * unit, h: area.h * 0.9 }; x += n * unit; return i % 2 ? [] : [r] })
  }
  const bytes = new TextEncoder().encode(text)
  if (bytes.length > 2300) throw new Error('Metin karekoda sığmıyor.')
  const qr = qrcode(0, 'M')
  qr.addData(String.fromCharCode(...bytes), 'Byte')
  qr.make()
  const n = qr.getModuleCount()
  const unit = Math.min(area.w, area.h) / (n + 8)
  const [x0, y0] = [area.x + (area.w - unit * n) / 2, area.y + (area.h - unit * n) / 2]
  const out: Rect[] = []
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue
    let to = c
    while (to + 1 < n && qr.isDark(r, to + 1)) to++
    // Satır aralarında ince beyaz çizgi görünmesin diye çok az bindirilir.
    out.push({ x: x0 + c * unit, y: y0 + r * unit, w: (to - c + 1) * unit, h: unit * 1.02 })
    c = to
  }
  return out
}
