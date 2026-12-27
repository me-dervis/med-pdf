/** Sayfada çizilmiş yatay ve dikey çizgiler. Tablo hücreleri bunlara göre ayrılır. Ölçüler ekrandaki sayfaya göredir. */
import type { Rect } from '../shared/types'
import type { PdfDocument } from './pdf-document'

/** `at`: çizginin yeri; `a` ile `b` iki ucu. */
export interface Bar { a: number; b: number; at: number; /** Dikey bir çizgiyle birleşiyor: tablonun parçası. */ grid?: boolean; /** Kesiştiği öteki çizgilerle ortak kümesi. */ net?: object }
export interface Rules { across: Bar[]; walls: Bar[] }
type Put = (x: number, y: number) => [number, number]

const THIN = 3
/** Uç uca gelen parçalar tek çizgi olur; Word her hücrenin kenarını ayrı bir dikdörtgen olarak yazar. */
function fuse(list: Bar[]): Bar[] {
  const out: Bar[] = []
  const sorted = [...list].sort((p, q) => p.at - q.at)
  for (let i = 0; i < sorted.length;) {
    let j = i
    while (j < sorted.length && sorted[j].at - sorted[i].at < 1) j++
    let last: Bar | null = null
    for (const l of sorted.slice(i, j).sort((p, q) => p.a - q.a)) { if (last && l.a <= last.b + 1.5) last.b = Math.max(last.b, l.b); else out.push(last = { ...l, at: sorted[i].at }) }
    i = j
  }
  return out
}
/** Bir yolun yatay ve dikey kenarları. İnce dolu dikdörtgen de çizgidir; geniş dolgunun kenarı çizgi sayılmaz. */
function edges(d: PdfDocument, obj: number, rect: Rect, put: Put, across: Bar[], down: Bar[]): number {
  const { m } = d
  const { x, y, w, h } = rect
  return d.withMem(16, (p) => {
    const [fill, stroke] = m.FPDFPath_GetDrawMode(obj, p, p + 4) ? [d.view().getInt32(p, true) !== 0, d.view().getInt32(p + 4, true) !== 0] : [true, false]
    const clear = (read: typeof m.FPDFPageObj_GetFillColor): boolean => read(obj, p, p + 4, p + 8, p + 12) && d.view().getUint32(p + 12, true) === 0
    const line = stroke && !clear(m.FPDFPageObj_GetStrokeColor)
    if (!line && !(fill && !clear(m.FPDFPageObj_GetFillColor))) return 0
    if (h < THIN && w < THIN) { across.push({ a: x, b: x + w, at: y + h / 2 }); down.push({ a: y, b: y + h, at: x + w / 2 }); return 0 }
    if (h < THIN) { across.push({ a: x, b: x + w, at: y + h / 2 }); return 0 }
    if (w < THIN) { down.push({ a: y, b: y + h, at: x + w / 2 }); return 0 }
    if (!line) return 0
    const n = m.FPDFPath_CountSegments(obj)
    if (n > 4000) return 0
    let from: [number, number] = [0, 0]
    let start = from
    const side = (to: [number, number]): void => {
      const [l, t] = [Math.min(from[0], to[0]), Math.min(from[1], to[1])]
      const [dx, dy] = [Math.abs(from[0] - to[0]), Math.abs(from[1] - to[1])]
      if (dy < 0.5 && dx > 2) across.push({ a: l, b: l + dx, at: t }); else if (dx < 0.5 && dy > 2) down.push({ a: t, b: t + dy, at: l })
    }
    for (let i = 0; i < n; i++) {
      const s = m.FPDFPath_GetPathSegment(obj, i)
      if (!m.FPDFPathSegment_GetPoint(s, p, p + 4)) continue
      const to = put(d.view().getFloat32(p, true), d.view().getFloat32(p + 4, true))
      const kind = m.FPDFPathSegment_GetType(s)
      if (kind === 2) start = to; else if (kind === 0) side(to)
      from = to
      if (m.FPDFPathSegment_GetClose(s)) { side(start); from = start }
    }
    return n
  })
}
/**
 * `walls`: yazıları ayıran dikey çizgiler. Tek sözcüğü çevreleyen küçük çerçeve ayırmaz; tablo, kesişen çizgilerden
 * ya da birkaç satır boyunca süren bir dikey çizgiden anlaşılır.
 */
export function readRules(d: PdfDocument, paths: { obj: number; rect: Rect; put: Put }[]): Rules {
  const [across, down]: Bar[][] = [[], []]
  let read = 0
  for (const x of paths) if (read < 40000) read += edges(d, x.obj, x.rect, x.put, across, down)
  const H = fuse(across).filter((l) => l.b - l.a > 6)
  const V = fuse(down).filter((l) => l.b - l.a > 6)
  const near = 2.5
  const group = new Map<Bar, Bar>()
  const root = (b: Bar): Bar => { let r = b; while (group.has(r)) r = group.get(r)!; if (r !== b) group.set(b, r); return r }
  for (const v of V) {
    let [lo, hi] = [0, H.length]
    while (lo < hi) { const mid = (lo + hi) >> 1; if (H[mid].at < v.a - near) lo = mid + 1; else hi = mid }
    for (let i = lo; i < H.length && H[i].at <= v.b + near; i++) {
      if (v.at < H[i].a - near || v.at > H[i].b + near) continue
      const [p, q] = [root(v), root(H[i])]
      if (p !== q) group.set(p, q)
    }
  }
  const nets = new Map<Bar, { xs: number[]; ys: number[] }>()
  const net = (b: Bar): { xs: number[]; ys: number[] } => { const r = root(b); let n = nets.get(r); if (!n) nets.set(r, n = { xs: [], ys: [] }); return n }
  // İkisi de yerine göre sıralıdır; aynı hizadaki parçalar bir kez sayılır.
  const count = (l: number[], at: number): void => { if (!l.length || at - l.at(-1)! > near) l.push(at) }
  for (const h of H) count(net(h).ys, h.at)
  for (const v of V) count(net(v).xs, v.at)
  const table = (b: Bar): boolean => { const { xs, ys } = net(b); return xs.length > 0 && ys.length > 1 && (xs.length > 2 || ys.length > 2 || ys[1] - ys[0] > 26) }
  return { across: H.map((h) => ({ ...h, grid: table(h) })), walls: V.filter((v) => v.b - v.a > 30 || table(v)).map((v) => ({ ...v, net: net(v) })) }
}
