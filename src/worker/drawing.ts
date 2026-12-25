/** Teknik çizim bilgileri: katmanlar, belgede yazılı ölçek, coğrafi konum. */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFPage } from '@cantoo/pdf-lib'
import { MM, UNITS, type Layer, type PageFacts, type Region, type Unit } from '../shared/measure'
import { finish, load, type Env } from './jobs'

const N = PDFName.of
const nums = (a: PDFArray | undefined): number[] => a ? a.asArray().map((_, i) => a.lookupMaybe(i, PDFNumber)?.asNumber() ?? NaN) : []
const str = (o: unknown): string => o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : ''
const arr = (d: PDFDict | undefined, k: string): PDFArray | undefined => { const v = d?.lookup(N(k)); return v instanceof PDFArray ? v : undefined }
const dict = (d: PDFDict | undefined, k: string): PDFDict | undefined => { const v = d?.lookup(N(k)); return v instanceof PDFDict ? v : undefined }
const refs = (a: PDFArray | undefined): PDFRef[] => a ? a.asArray().filter((x) => x instanceof PDFRef) : []

function config(doc: PDFDocument): { groups: PDFRef[]; view: PDFDict } | null {
  const oc = dict(doc.catalog, 'OCProperties')
  const groups = refs(arr(oc, 'OCGs'))
  if (!oc || !groups.length) return null
  const view = dict(oc, 'D') ?? (doc.context.obj({}) as PDFDict)
  oc.set(N('D'), view)
  return { groups, view }
}
function list(doc: PDFDocument): Layer[] {
  const c = config(doc)
  if (!c) return []
  const [on, off, locked] = ['ON', 'OFF', 'Locked'].map((k) => new Set(refs(arr(c.view, k))))
  const base = c.view.lookup(N('BaseState')) === N('OFF')
  return c.groups.map((r, index) => ({ index, name: str(doc.context.lookupMaybe(r, PDFDict)?.lookup(N('Name'))) || `Katman ${index + 1}`, on: on.has(r) || (!base && !off.has(r)), locked: locked.has(r) }))
}

const LABELS: Record<string, Unit> = { mm: 'mm', cm: 'cm', m: 'm', km: 'km', in: 'inç', '"': 'inç', ft: 'ft', "'": 'ft' }
function facts(page: PDFPage): PageFacts {
  const userUnit = page.node.lookupMaybe(N('UserUnit'), PDFNumber)?.asNumber() || 1
  const out: PageFacts = { per: null, unit: null, userUnit, regions: [], boxes: [] }
  const box = page.getCropBox()
  const turn = ((page.getRotation().angle % 360) + 360) % 360
  const seen = (x: number, y: number): { x: number; y: number } => {
    const [u, v] = [x - box.x, y - box.y]
    return turn === 90 ? { x: v, y: u } : turn === 180 ? { x: box.width - u, y: v } : turn === 270 ? { x: box.height - v, y: box.width - u } : { x: u, y: box.height - v }
  }
  for (const [kind, key, b] of [['crop', 'CropBox', box], ['bleed', 'BleedBox', page.getBleedBox()], ['trim', 'TrimBox', page.getTrimBox()], ['art', 'ArtBox', page.getArtBox()]] as const) {
    if (!page.node.has(N(key))) continue
    const [p, q] = [seen(b.x, b.y), seen(b.x + b.width, b.y + b.height)]
    out.boxes.push({ kind, rect: { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) } })
  }
  const ports = arr(page.node, 'VP')
  for (let i = 0; i < (ports?.size() ?? 0); i++) {
    const port = ports!.lookup(i)
    if (!(port instanceof PDFDict)) continue
    const m = dict(port, 'Measure')
    const b = nums(arr(port, 'BBox'))
    if (!m || b.length !== 4 || b.some(Number.isNaN)) continue
    const [x0, y0, x1, y1] = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])]
    if (m.lookup(N('Subtype')) === N('GEO')) {
      const [g, l] = [nums(arr(m, 'GPTS')), nums(arr(m, 'LPTS'))]
      const at = l.length ? l : [0, 0, 0, 1, 1, 1, 1, 0]
      const known: Region['known'] = []
      for (let k = 0; k + 1 < Math.min(g.length, at.length); k += 2) if (![g[k], g[k + 1], at[k], at[k + 1]].some(Number.isNaN)) known.push({ ...seen(x0 + at[k] * (x1 - x0), y0 + at[k + 1] * (y1 - y0)), lat: g[k], lon: g[k + 1] })
      const [p, q] = [seen(x0, y0), seen(x1, y1)]
      if (known.length >= 3) out.regions.push({ rect: { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(p.x - q.x), h: Math.abs(p.y - q.y) }, known })
    } else if (out.per === null) {
      const step = (k: string): { c: number; u: Unit | undefined } | null => { const f = arr(m, k)?.lookup(0); return f instanceof PDFDict ? { c: f.lookupMaybe(N('C'), PDFNumber)?.asNumber() ?? 1, u: LABELS[str(f.lookup(N('U'))).trim().toLowerCase()] } : null }
      const [x, d] = [step('X'), step('D')]
      const unit = d?.u ?? x?.u
      const factor = (x?.c ?? 0) * (d?.c ?? 1)
      if (unit && factor > 0) { out.unit = unit; out.per = Math.round(factor * UNITS[unit] / (MM * userUnit) * 1e4) / 1e4 }
    }
  }
  return out
}
export async function drawing({ m }: Env, bytes: Uint8Array): Promise<{ layers: Layer[]; pages: PageFacts[] }> {
  const doc = await load(m, bytes)
  return { layers: list(doc), pages: doc.getPages().map(facts) }
}
export async function setLayers({ m }: Env, bytes: Uint8Array, on: boolean[]): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  const c = config(doc)
  if (!c) throw new Error('Bu belgede katman yok.')
  const now = list(doc)
  now.forEach((l) => { if (l.locked) on[l.index] = l.on })
  const pick = (v: boolean): PDFArray => doc.context.obj(c.groups.filter((_, i) => on[i] === v)) as PDFArray
  c.view.set(N('ON'), pick(true))
  c.view.set(N('OFF'), pick(false))
  // Ekranda görünürlüğü kendiliğinden belirleyen kural kullanıcının seçimini ezmesin.
  const auto = arr(c.view, 'AS')
  const changed = new Set(c.groups.filter((_, i) => on[i] !== now[i].on))
  for (let i = 0; i < (auto?.size() ?? 0); i++) {
    const rule = auto!.lookup(i)
    if (rule instanceof PDFDict && rule.lookup(N('Event')) === N('View')) rule.set(N('OCGs'), doc.context.obj(refs(arr(rule, 'OCGs')).filter((r) => !changed.has(r))))
  }
  return finish(m, doc)
}
