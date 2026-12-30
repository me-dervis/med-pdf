/** Taranmış sayfada alt alta yazılan formüller: yazıya çevrilince kesirler dağılır, Yunan harfleri yanlış okunur. Yerleri bulunur ki görüntü olarak kalsınlar. */
import type { Rect } from '../shared/types'

/** Okunmuş sözcük. `slant` 1'den ne kadar büyükse yazı o kadar eğiktir. */
export interface Token { text: string; ink: Rect; slant: number; line: number; /** Kesin okunmadıysa sözcük sanılan parça simge olabilir. */ sure?: boolean }
/** Yatay çizgi. */
export interface Dash { at: number; a: number; b: number }

const right = (r: Rect): number => r.x + r.w
const low = (r: Rect): number => r.y + r.h
const join = (l: Rect[]): Rect => { const [x, y] = [Math.min(...l.map((r) => r.x)), Math.min(...l.map((r) => r.y))]; return { x, y, w: Math.max(...l.map(right)) - x, h: Math.max(...l.map(low)) - y } }
const middle = (r: Rect): number => r.x + r.w / 2
const holds = (r: Rect, q: Rect): boolean => { const [x, y] = [middle(q), q.y + q.h / 2]; return x >= r.x && x <= right(r) && y >= r.y && y <= low(r) }
/** Formülün sağ kıyıdaki numarası: (5), (2.1). */
const numbered = (t: Token): boolean => /^\(\d+([.-]\d+)*[a-z]?\)$/.test(t.text)
/** Formülde de geçebilen işlev adları dışındaki uzunca sözcük. */
const wordy = (t: Token): boolean => t.sure !== false && /\p{L}{4,}/u.test(t.text) && !/^\(?(sinh|cosh|tanh|sin|cos|tan|cot|log|exp|lim|max|min)/i.test(t.text)

/** Çizginin hem üstünde hem altında ortalanmış, ondan taşmayan kısa yazı varsa kesirdir. Tablo ve alt çizgi değildir. */
function fraction(bar: Dash, marks: Rect[], tokens: Token[], cap: number): Rect | null {
  const long = bar.b - bar.a
  const near = marks.filter((m) => m.h > cap * 0.3 && right(m) > bar.a - 0.3 * cap && m.x < bar.b + 0.3 * cap)
  const side = (up: boolean): Rect | null => {
    const gap = (m: Rect): number => up ? bar.at - low(m) : m.y - bar.at
    // Küçük harfin üstü boştur; payda çizgiden daha uzak görünür.
    const first = near.filter((m) => gap(m) > -0.15 * cap && gap(m) < cap * (up ? 1 : 1.35) && middle(m) > bar.a && middle(m) < bar.b)
    if (!first.length) return null
    const band = join(first)
    const row = near.filter((m) => Math.min(low(m), low(band)) - Math.max(m.y, band.y) > 0.75 * m.h).sort((a, b) => a.x - b.x)
    // Sütunları ayrık olan satır tablodur.
    if (row.some((m, i) => i > 0 && m.x - Math.max(...row.slice(0, i).map(right)) > cap * 2)) return null
    const box = join(row)
    return box.x < bar.a - 0.45 * cap || right(box) > bar.b + 0.45 * cap || Math.abs(middle(box) - (bar.a + bar.b) / 2) > cap * 0.8 ? null : box
  }
  const [top, bottom] = [side(true), side(false)]
  if (!top || !bottom || long - Math.max(top.w, bottom.w) > cap * 2.2) return null
  const words = (r: Rect): number => tokens.filter((t) => wordy(t) && holds(r, t.ink)).length
  if (words(top) > 1 || words(bottom) > 1 || (words(top) && bar.at - low(top) < 0.25 * cap && long - top.w < 0.6 * cap)) return null
  return join([top, bottom])
}

/** Formüllerin sayfadaki yerleri. `marks`: harf parçaları, `walls`: dikey tablo çizgileri; ölçüler sayfanınkidir. */
export function formulas(tokens: Token[], marks: Rect[], bars: Dash[], walls: Dash[]): Rect[] {
  const tall = tokens.map((t) => t.ink.h).sort((a, b) => a - b)
  const cap = (tall[tall.length >> 1] ?? 0) * 0.85
  if (!cap) return []
  const lines = new Map<number, Token[]>()
  for (const t of tokens) { const l = lines.get(t.line); if (l) l.push(t); else lines.set(t.line, [t]) }
  const prose = new Set([...lines].filter(([, l]) => l.filter(wordy).length > 2).map(([id]) => id))
  const free = tokens.filter((t) => !prose.has(t.line))
  // Alt simge olarak yazılmış uzun sözcük formülün parçasıdır.
  const big = (t: Token): boolean => wordy(t) && t.ink.h > 0.8 * (cap / 0.85)
  // Kısa kesir çizgisi harf parçalarının arasındadır.
  const dashes = [...bars, ...marks.filter((m) => m.w > cap * 0.8 && m.h < cap * 0.25 && m.w > m.h * 4).map((m): Dash => ({ at: m.y + m.h / 2, a: m.x, b: right(m) }))]
    .filter((b) => !walls.some((w) => w.at > b.a - 3 && w.at < b.b + 3 && w.a < b.at + 3 && w.b > b.at - 3))
  const seeds = dashes.flatMap((b) => fraction(b, marks, tokens, cap) ?? [])
  // Türevin paydası (∂x, dy): çizgisi harflere değdiğinden ayrı bulunamasa da üstünde yazı durur.
  for (const t of free) if (/^[ad∂ðô][xyzrt]$/.test(t.text)) {
    const above = marks.filter((m) => m.h > cap * 0.3 && t.ink.y - low(m) > -0.2 * cap && t.ink.y - low(m) < 1.2 * cap && middle(m) > t.ink.x - 0.5 * cap && middle(m) < right(t.ink) + 0.5 * cap)
    if (above.length) seeds.push(join([t.ink, ...above]))
  }
  const inMath = (t: Token): boolean => t.slant > 1.15 && /^[^\p{L}]*\p{L}{1,3}[^\p{L}]*$/u.test(t.text)
  // Kesirsiz eşitlik: kısa eğik harfler ve eşittir. Birim tablosunda harfler diktir.
  // Eşittir okunamamışsa birkaç eğik harf aranır.
  for (const [id, l] of lines) if (!prose.has(id) && l.length > 2 && l.filter(wordy).length < 2 && (l.some((t) => t.text.includes('=')) ? l.some(inMath) : !l.some(wordy) && l.filter(inMath).length > 2)) seeds.push(join(l.filter((t) => !numbered(t)).map((t) => t.ink)))

  const out: Rect[] = []
  for (let zone of seeds) {
    if (out.some((r) => holds(r, zone))) continue
    // Aynı hizada ya da hemen altında, üstünde duran parçalar formülün devamıdır; paragraf satırlarına ve uzaktaki formül numarasına uzanmaz.
    const rest = new Set<{ ink: Rect; text?: string }>([...free.filter((t) => !numbered(t)), ...marks.filter((m) => !tokens.some((t) => holds({ x: t.ink.x - 1, y: t.ink.y - 1, w: t.ink.w + 2, h: t.ink.h + 2 }, m))).map((ink) => ({ ink }))])
    for (let grew = true; grew;) {
      grew = false
      for (const t of rest) {
        const beside = Math.max(t.ink.x - right(zone), zone.x - right(t.ink))
        const over = Math.min(low(t.ink), low(zone)) - Math.max(t.ink.y, zone.y)
        // Formülün kesir çizgisine değen uzun sözcük paydır ya da paydadır.
        const onBar = dashes.some((d) => d.a < t.ink.x + 2 && d.b > right(t.ink) - 2 && d.at > zone.y && d.at < low(zone) + cap && middle(zone) > d.a - 6 * cap && middle(zone) < d.b + 6 * cap && d.b - d.a - t.ink.w < 8 * cap && Math.min(Math.abs(d.at - low(t.ink)), Math.abs(t.ink.y - d.at)) < 0.7 * cap)
        const plain = t.text !== undefined && big(t as Token) && !onBar
        if (over > 0.4 * t.ink.h ? beside < cap * (plain ? 1.2 : 2.5) : !plain && over > -0.35 * cap && beside < 0) { zone = join([zone, t.ink]); rest.delete(t); grew = true }
      }
    }
    out.push(zone)
  }
  return out
}
