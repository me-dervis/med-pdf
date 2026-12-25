/** Notlar (vurgu, çizim, metin, damga) ve form alanları. Koordinatlar ekranda görünen sayfanın sol üst köşesine göredir. */
import { randomUUID } from 'node:crypto'
import type { Color, Edit, Field, NewNote, Note, NoteKind, PageMarks, Rect } from '../shared/types'
import { formatNumber, parseCalc, toNumber, type Calc } from '../shared/calc'
import { around, corners, isFilled, overhang, shapePath, type Drawn, type Point } from '../shared/shapes'
import { drawing, fieldLook, PAPER, stamp, textBox, TextError, type FieldStyle, type TextLook } from './appearance'
import { PdfDocument, PdfError } from './pdf-document'

const KINDS: Record<number, NoteKind> = { 1: 'comment', 3: 'text', 4: 'shape', 5: 'shape', 6: 'shape', 7: 'shape', 8: 'shape', 9: 'highlight', 10: 'underline', 11: 'underline', 12: 'strikeout', 13: 'stamp', 14: 'caret', 15: 'ink', 17: 'file' }
const CODE = { comment: 1, text: 3, line: 4, arrow: 4, rect: 5, oval: 6, polygon: 7, cloud: 7, polyline: 8, highlight: 9, underline: 10, strikeout: 12, stamp: 13, cross: 13, check: 13, dot: 13, ring: 13, caret: 14, ink: 15, file: 17 } as const
const WIDGET = 20
const OPEN_ARROW = 4
const FIELD = { checkbox: 2, radio: 3, combo: 4, list: 5, text: 6 }
const PRINT = 4
const HIDDEN = 2 | 32
const OWN = 'medpdf-'
/** Form işaretleri dosyada damga türündendir; adlarından tanınır. */
const TICK = `${OWN}isaret-`
const GROUP = 2
const FORMAT = 13
const CALCULATE = 15
const script = (d: PdfDocument, a: number, event: number): string => d.readUtf16((b, n) => d.m.FPDFAnnot_GetFormAdditionalActionJavaScript(d.form, a, event, b, n))

const fail = (message: string): never => { throw new PdfError('FAILED', message) }
const rotation = (d: PdfDocument, page: number): number => d.m.FPDFPage_GetRotation(page) * 90

/** Görünen koordinat ile PDF koordinatı arasında çevirir. */
function space(d: PdfDocument, page: number): { toPage(x: number, y: number): [number, number]; toView(r: Rect): Rect; fromView(r: Rect): Rect } {
  const K = 100
  const w = Math.round(d.m.FPDF_GetPageWidthF(page) * K)
  const h = Math.round(d.m.FPDF_GetPageHeightF(page) * K)
  const box = ([ax, ay]: number[], [bx, by]: number[]): Rect => ({ x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) })
  const toPage = (x: number, y: number): [number, number] => d.withMem(16, (p) => {
    d.m.FPDF_DeviceToPage(page, 0, 0, w, h, 0, Math.round(x * K), Math.round(y * K), p, p + 8)
    return [d.view().getFloat64(p, true), d.view().getFloat64(p + 8, true)]
  })
  const point = (x: number, y: number): [number, number] => d.withMem(8, (p) => {
    d.m.FPDF_PageToDevice(page, 0, 0, w, h, 0, x, y, p, p + 4)
    return [d.view().getInt32(p, true) / K, d.view().getInt32(p + 4, true) / K]
  })
  return { toPage, toView: (r) => box(point(r.x, r.y), point(r.x + r.w, r.y + r.h)), fromView: (r) => box(toPage(r.x, r.y), toPage(r.x + r.w, r.y + r.h)) }
}

const floats = <T>(d: PdfDocument, v: number[], fn: (p: number) => T): T => d.withMem(v.length * 4, (p) => {
  const view = d.view()
  v.forEach((x, i) => view.setFloat32(p + i * 4, x, true))
  return fn(p)
})
/** PDFium dikdörtgeni sol, üst, sağ, alt sırasıyla ister. */
const setRect = (d: PdfDocument, a: number, r: Rect): boolean => floats(d, [r.x, r.y + r.h, r.x + r.w, r.y], (p) => d.m.FPDFAnnot_SetRect(a, p))
const getRect = (d: PdfDocument, a: number): Rect => d.withMem(16, (p) => {
  d.m.FPDFAnnot_GetRect(a, p)
  const [l, t, r, b] = [0, 4, 8, 12].map((o) => d.view().getFloat32(p + o, true))
  return { x: Math.min(l, r), y: Math.min(t, b), w: Math.abs(r - l), h: Math.abs(t - b) }
})
const getString = (d: PdfDocument, a: number, key: string): string => d.readUtf16((b, n) => d.m.FPDFAnnot_GetStringValue(a, key, b, n))
const setString = (d: PdfDocument, a: number, key: string, v: string): boolean => d.withUtf16(v, (p) => d.m.FPDFAnnot_SetStringValue(a, key, p))
const colorOf = (d: PdfDocument, call: (r: number, g: number, b: number) => boolean): Color | null => d.withMem(12, (p) =>
  call(p, p + 4, p + 8) ? [0, 4, 8].map((o) => d.view().getUint32(p + o, true)) as Color : null)
const number = (d: PdfDocument, call: (p: number) => boolean): number => d.withMem(4, (p) => call(p) ? d.view().getFloat32(p, true) : 0)

function withAnnot<T>(d: PdfDocument, page: number, index: number, fn: (a: number) => T): T {
  const a = d.m.FPDFPage_GetAnnot(page, index)
  if (!a) return fail('Bu öge belgede bulunamadı.')
  try { return fn(a) } finally { d.m.FPDFPage_CloseAnnot(a) }
}
/** Notun bağlı olduğu öteki notun sırası; yoksa -1. */
function linked(d: PdfDocument, page: number, a: number, key: string): number {
  const other = d.m.FPDFAnnot_GetLinkedAnnot(a, key)
  if (!other) return -1
  try { return d.m.FPDFPage_GetAnnotIndex(page, other) } finally { d.m.FPDFPage_CloseAnnot(other) }
}
const textStyle = (d: PdfDocument, a: number): { size: number; color: Color } => d.withMem(20, (p) => {
  const ok = d.m.EPDFAnnot_GetDefaultAppearance(a, p, p + 4, p + 8, p + 12, p + 16)
  const v = d.view()
  return ok ? { size: v.getFloat32(p + 4, true) || 12, color: [8, 12, 16].map((o) => v.getUint32(p + o, true)) as Color } : { size: 12, color: [0, 0, 0] }
})

// --- okuma

export function marks(d: PdfDocument, index: number): PageMarks {
  return d.withPage(index, (page) => {
    const out: PageMarks = { notes: [], fields: [] }
    const at = space(d, page)
    for (let i = 0; i < d.m.FPDFPage_GetAnnotCount(page); i++) {
      const a = d.m.FPDFPage_GetAnnot(page, i)
      if (!a) continue
      try {
        const type = d.m.FPDFAnnot_GetSubtype(a)
        const replyTo = type !== WIDGET && KINDS[type] && d.m.EPDFAnnot_GetReplyType(a) !== GROUP ? linked(d, page, a, 'IRT') : -1
        // Yanıtlar sayfada görünmez ama notun altında okunur.
        if (d.m.FPDFAnnot_GetFlags(a) & HIDDEN && replyTo < 0) continue
        const rect = at.toView(getRect(d, a))
        if (type === WIDGET) { const f = field(d, a, i, rect); if (f) out.fields.push(f) }
        else if (KINDS[type]) out.notes.push(replyTo < 0 ? note(d, a, i, KINDS[type], rect) : { ...note(d, a, i, KINDS[type], rect), replyTo, movable: false })
      } finally { d.m.FPDFPage_CloseAnnot(a) }
    }
    return out
  })
}

function note(d: PdfDocument, a: number, index: number, type: NoteKind, rect: Rect): Note {
  const name = getString(d, a, 'NM')
  const own = name.startsWith(OWN)
  const kind = type === 'stamp' && name.startsWith(TICK) ? 'tick' : type
  const fixed = kind === 'stamp' || kind === 'tick' || kind === 'file'
  return {
    index, kind, rect, replyTo: null, text: getString(d, a, 'Contents').replace(/\r\n?/g, '\n'), author: getString(d, a, 'T'), time: getString(d, a, 'M'),
    // Başka programın metin kutusunun biçimi korunamaz; yalnızca kendi yazdıklarımız yeniden çizilir.
    editable: kind === 'text' ? own : !fixed,
    movable: kind === 'comment' || kind === 'text' || fixed
  }
}

function field(d: PdfDocument, a: number, index: number, rect: Rect): Field | null {
  if (!d.form) return null
  const kind = Object.entries(FIELD).find(([, n]) => n === d.m.FPDFAnnot_GetFormFieldType(d.form, a))?.[0] as Field['kind'] | undefined
  if (!kind) return null
  const flags = d.m.FPDFAnnot_GetFormFieldFlags(d.form, a)
  const read = (f: 'FPDFAnnot_GetFormFieldName' | 'FPDFAnnot_GetFormFieldAlternateName' | 'FPDFAnnot_GetFormFieldValue'): string => d.readUtf16((b, n) => d.m[f](d.form, a, b, n))
  const options = kind === 'combo' || kind === 'list'
    ? Array.from({ length: Math.max(0, d.m.FPDFAnnot_GetOptionCount(d.form, a)) }, (_, i) => d.readUtf16((b, n) => d.m.FPDFAnnot_GetOptionLabel(d.form, a, i, b, n))) : []
  return {
    index, kind, rect, options,
    name: read('FPDFAnnot_GetFormFieldName'),
    label: read('FPDFAnnot_GetFormFieldAlternateName') || read('FPDFAnnot_GetFormFieldName') || 'Form alanı',
    value: read('FPDFAnnot_GetFormFieldValue').replace(/\r\n?/g, '\n'),
    checked: (kind === 'checkbox' || kind === 'radio') && d.m.FPDFAnnot_IsChecked(d.form, a),
    readOnly: (flags & 1) !== 0, required: (flags & 2) !== 0,
    multiline: kind === 'text' && (flags & 1 << 12) !== 0, password: kind === 'text' && (flags & 1 << 13) !== 0,
    editable: kind === 'combo' && (flags & 1 << 18) !== 0,
    maxLength: kind === 'text' ? number(d, (p) => d.m.FPDFAnnot_GetNumberValue(a, 'MaxLen', p)) || null : null,
    calculated: ((js) => js !== '' && !parseCalc(js))(script(d, a, CALCULATE))
  }
}

// --- yazma

/** Yazı hatasını kullanıcıya anlatılabilecek hataya çevirir. */
async function look<T>(make: Promise<T>): Promise<T> {
  try { return await make } catch (e) { return e instanceof TextError ? fail(e.message) : Promise.reject(e) }
}
function setLook(d: PdfDocument, a: number, pdf: Uint8Array): void {
  const src = PdfDocument.open(d.m, pdf)
  try { if (!d.m.EPDFAnnot_SetAppearanceFromPage(a, src.doc, 0)) fail('Görünüm oluşturulamadı.') } finally { src.close() }
}
const today = (): string => `D:${new Date().toISOString().replace(/[-:T]|\..*/g, '')}Z`

type Single = Exclude<NewNote, { kind: 'replace' }>
interface Look { rect: Rect; pdf: Uint8Array; text?: TextLook }
const CLIP = 18

/** Görünümü burada çizilen notlar; ötekileri PDFium kendisi çizer. */
async function lookOf(n: Single, rotate: number): Promise<Look | null> {
  const shape = async (kind: Drawn, points: Point[], pen: number): Promise<Look> => {
    const rect = around(points, kind === 'ring' ? 0 : overhang(kind, pen))
    const d = shapePath(kind, points, pen)
    return { rect, pdf: await drawing(rect, [isFilled(kind) ? { d, color: n.color, fill: n.color } : { d, color: n.color, pen }], rotate) }
  }
  switch (n.kind) {
    case 'text': {
      const text = await look(textBox(n.text, n.size, n.color, n.width, rotate, n.boxed || n.tip ? { tip: n.tip ? [n.tip[0] - n.x, n.tip[1] - n.y] : null } : undefined))
      return { rect: { ...text.area, x: n.x + text.area.x, y: n.y + text.area.y }, pdf: text.pdf, text }
    }
    case 'stamp': { const { w, h, pdf } = await look(stamp(n.text, n.color, rotate)); return { rect: { x: n.x, y: n.y, w, h }, pdf } }
    case 'arrow': return shape('arrow', [n.from, n.to], n.width)
    case 'polygon': case 'polyline': case 'cloud': return shape(n.kind, n.points, n.width)
    case 'ring': return shape('ring', corners(n), n.width)
    case 'cross': case 'check': case 'dot': return shape(n.kind, corners({ x: n.x, y: n.y, w: n.size, h: n.size }), n.size * 0.13)
    case 'caret': return shape('caret', corners({ x: n.x - n.h * 0.28, y: n.y + n.h * 0.7, w: n.h * 0.56, h: n.h * 0.5 }), 0.5)
    default: return null
  }
}
/** Metin kutusunun yerini, varsa okunu ve kutunun ok içindeki payını yazar. */
function setTextLook(d: PdfDocument, a: number, at: ReturnType<typeof space>, { rect, pdf, text }: Look): void {
  const outer = at.fromView(rect)
  setRect(d, a, outer)
  if (text?.line) {
    const [x, y] = [rect.x - text.area.x, rect.y - text.area.y]
    const inner = at.fromView({ x, y, ...text.box })
    floats(d, text.line.flatMap(([u, v]) => at.toPage(x + u, y + v)), (p) => d.m.EPDFAnnot_SetCalloutLine(a, p, 2))
    d.m.EPDFAnnot_SetRectangleDifferences(a, Math.max(0, inner.x - outer.x), Math.max(0, outer.y + outer.h - inner.y - inner.h), Math.max(0, outer.x + outer.w - inner.x - inner.w), Math.max(0, inner.y - outer.y))
  }
  setLook(d, a, pdf)
}

export async function addNotes(d: PdfDocument, list: NewNote[], author = ''): Promise<void> {
  if (!list.every((n) => Number.isInteger(n.page) && n.page >= 0 && n.page < d.pageCount)) fail('Sayfa bulunamadı.')
  for (const n of list) {
    if (n.kind !== 'replace') { await addNote(d, n, author); continue }
    const { page, color, rects, text } = n
    const end = rects.at(-1)
    if (!end) fail('Değiştirilecek yazı seçilmemiş.')
    const main = await addNote(d, { page, color, kind: 'caret', x: end!.x + end!.w, y: end!.y, h: end!.h, text }, author)
    const strike = await addNote(d, { page, color, kind: 'strikeout', rects }, author)
    d.withPage(page, (p) => withAnnot(d, p, main, (m) => withAnnot(d, p, strike, (s) => {
      d.m.EPDFAnnot_SetIntent(m, 'Replace')
      d.m.EPDFAnnot_SetIntent(s, 'StrikeOutTextEdit')
      if (!d.m.EPDFAnnot_SetLinkedAnnot(s, 'IRT', m) || !d.m.EPDFAnnot_SetReplyType(s, GROUP)) fail('Not eklenemedi.')
    })))
  }
}
/** Eklenen notun sayfadaki sırasını döndürür. */
async function addNote(d: PdfDocument, n: Single, author: string): Promise<number> {
  const own = await lookOf(n, d.withPage(n.page, (p) => rotation(d, p)))
  return d.withPage(n.page, (page) => {
    const at = space(d, page)
    const a = d.m.EPDFPage_CreateAnnot(page, CODE[n.kind])
    if (!a) fail('Not eklenemedi.')
    const path = (p: Point[]): number[] => p.flatMap(([x, y]) => at.toPage(x, y))
    try {
      if ('width' in n && n.kind !== 'text') d.m.EPDFAnnot_SetBorderStyle(a, 1, n.width)
      if ('rects' in n) {
        const pts: Point[] = []
        for (const r of n.rects) {
          // Dörtgen, yazının okunduğu yöne göre sol üst, sağ üst, sol alt, sağ alt sırasıyla verilir.
          const q = [at.toPage(r.x, r.y), at.toPage(r.x + r.w, r.y), at.toPage(r.x, r.y + r.h), at.toPage(r.x + r.w, r.y + r.h)]
          pts.push(...q)
          floats(d, q.flat(), (p) => d.m.FPDFAnnot_AppendAttachmentPoints(a, p))
        }
        setRect(d, a, around(pts))
      } else if ('strokes' in n) {
        const strokes = n.strokes.map(path)
        for (const s of strokes) floats(d, s, (p) => d.m.FPDFAnnot_AddInkStroke(a, p, s.length / 2))
        setRect(d, a, at.fromView(around(n.strokes.flat(), n.width)))
      } else if ('from' in n) {
        floats(d, path([n.from, n.to]), (p) => d.m.EPDFAnnot_SetLine(a, p, p + 8))
        if (n.kind === 'arrow') d.m.EPDFAnnot_SetLineEndings(a, 0, OPEN_ARROW)
        else setRect(d, a, at.fromView(around([n.from, n.to], n.width)))
      } else if ('points' in n) {
        floats(d, path(n.points), (p) => d.m.EPDFAnnot_SetVertices(a, p, n.points.length))
        if (n.kind === 'cloud') { d.m.EPDFAnnot_SetBorderEffect(a, 1); d.m.EPDFAnnot_SetIntent(a, 'PolygonCloud') }
      } else if (n.kind === 'rect' || n.kind === 'oval') setRect(d, a, at.fromView(n))
      else if (n.kind === 'comment') setRect(d, a, at.fromView({ x: n.x, y: n.y, w: 20, h: 20 }))
      if (n.kind === 'text') {
        d.m.EPDFAnnot_SetDefaultAppearance(a, 4, n.size, ...n.color)
        if (n.boxed || n.tip) { d.m.EPDFAnnot_SetColor(a, 0, ...PAPER); d.m.EPDFAnnot_SetBorderStyle(a, 1, 1) }
        if (n.tip) { d.m.EPDFAnnot_SetIntent(a, 'FreeTextCallout'); d.m.EPDFAnnot_SetLineEndings(a, OPEN_ARROW, OPEN_ARROW) }
      } else d.m.EPDFAnnot_SetColor(a, 0, ...n.color)
      if ('text' in n && n.text !== undefined) setString(d, a, 'Contents', n.text)
      sign(d, a, author, CODE[n.kind] === CODE.stamp && n.kind !== 'stamp' ? TICK : OWN)
      if (own) setTextLook(d, a, at, own)
      else if (!d.m.EPDFAnnot_GenerateAppearance(a)) fail('Not eklenemedi.')
      return d.m.FPDFPage_GetAnnotIndex(page, a)
    } finally { d.m.FPDFPage_CloseAnnot(a) }
  })
}
function sign(d: PdfDocument, a: number, author = '', name = OWN): void {
  if (author) setString(d, a, 'T', author)
  setString(d, a, 'NM', name + randomUUID())
  setString(d, a, 'M', today())
  d.m.FPDFAnnot_SetFlags(a, PRINT)
}

/** Dosyayı sayfada bir ataç simgesi olarak iliştirir. */
export async function attachNote(d: PdfDocument, e: Extract<Edit, { type: 'attachNote' }>): Promise<void> {
  const { file, color } = e
  if (!file) return fail('Dosya seçilmedi.')
  if (!(e.page >= 0 && e.page < d.pageCount)) return fail('Sayfa bulunamadı.')
  const rect = { x: e.x, y: e.y, w: CLIP, h: CLIP }
  const pdf = await drawing(rect, [
    { d: shapePath('ring', corners(rect), 1), color, pen: 1, fill: PAPER },
    { d: shapePath('clip', corners({ x: e.x + 2, y: e.y + 2, w: CLIP - 4, h: CLIP - 4 }), 1.3), color, pen: 1.3 }
  ], d.withPage(e.page, (p) => rotation(d, p)))
  d.withPage(e.page, (page) => {
    const a = d.m.EPDFPage_CreateAnnot(page, CODE.file)
    if (!a) fail('Dosya eklenemedi.')
    try {
      const f = d.withUtf16(file.name, (p) => d.m.FPDFAnnot_AddFileAttachment(a, p))
      if (!f || !d.setFile(f, file.bytes)) fail('Dosya eklenemedi.')
      d.m.EPDFAnnot_SetColor(a, 0, ...color)
      setString(d, a, 'Contents', file.name)
      sign(d, a, e.author)
      setTextLook(d, a, space(d, page), { rect, pdf })
    } finally { d.m.FPDFPage_CloseAnnot(a) }
  })
}

// --- silgi

const STEP = 1.2
/** Silginin değdiği parçaları çizimden çıkarır; geriye bir şey kalmazsa notu siler. */
export function erase(d: PdfDocument, e: Extract<Edit, { type: 'erase' }>): void {
  if (!(e.page >= 0 && e.page < d.pageCount)) return fail('Sayfa bulunamadı.')
  d.withPage(e.page, (page) => {
    const at = space(d, page)
    const rubber = e.paths.filter((p) => p.length).map((p) => p.map(([x, y]) => at.toPage(x, y)))
    const touched = ([x, y]: Point): boolean => rubber.some((p) => p.some((a, i) => {
      const b = p[i + 1] ?? a
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)))
      return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t) <= e.radius
    }))
    let hits = 0
    for (let i = d.m.FPDFPage_GetAnnotCount(page) - 1; i >= 0; i--) {
      const empty = withAnnot(d, page, i, (a) => {
        if (d.m.FPDFAnnot_GetSubtype(a) !== CODE.ink || d.m.FPDFAnnot_GetFlags(a) & HIDDEN) return false
        let hit = false
        const kept: Point[][] = []
        for (let s = 0; s < d.m.FPDFAnnot_GetInkListCount(a); s++) {
          const stroke = inkPath(d, a, s)
          const fine = stroke.flatMap((p, j): Point[] => {
            const q = stroke[j + 1]
            const n = q ? Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / STEP)) : 1
            return Array.from({ length: n }, (_, m) => q ? [p[0] + (q[0] - p[0]) * m / n, p[1] + (q[1] - p[1]) * m / n] : p)
          })
          if (!fine.some(touched)) { kept.push(stroke); continue }
          hit = true
          let run: Point[] = []
          for (const p of [...fine, null]) {
            if (p && !touched(p)) { run.push(p); continue }
            if (run.length > 1) kept.push(run)
            run = []
          }
        }
        if (!hit) return false
        hits++
        if (!kept.length) return true
        const width = d.withMem(4, (p) => { d.m.EPDFAnnot_GetBorderStyle(a, p); return d.view().getFloat32(p, true) }) || 1
        d.m.FPDFAnnot_RemoveInkList(a)
        for (const s of kept) floats(d, s.flat(), (p) => d.m.FPDFAnnot_AddInkStroke(a, p, s.length))
        setRect(d, a, around(kept.flat(), width))
        setString(d, a, 'M', today())
        if (!d.m.EPDFAnnot_GenerateAppearance(a)) fail('Çizim silinemedi.')
        return false
      })
      if (empty) dropNote(d, page, i)
    }
    if (!hits) fail('Silgi yalnızca serbest çizimleri siler; burada çizim yok.')
  })
}
const inkPath = (d: PdfDocument, a: number, index: number): Point[] => {
  const n = d.m.FPDFAnnot_GetInkListPath(a, index, 0, 0)
  return n ? points(d, n, (p) => d.m.FPDFAnnot_GetInkListPath(a, index, p, n)) : []
}
const points = (d: PdfDocument, n: number, call: (p: number) => unknown): Point[] => d.withMem(n * 8, (p) => {
  call(p)
  return Array.from({ length: n }, (_, i): Point => [d.view().getFloat32(p + i * 8, true), d.view().getFloat32(p + i * 8 + 4, true)])
})
function callout(d: PdfDocument, a: number): Point[] {
  const n = d.m.EPDFAnnot_GetCalloutLineCount(a)
  return n ? points(d, n, (p) => d.m.EPDFAnnot_GetCalloutLine(a, p, n)) : []
}

export async function setNoteText(d: PdfDocument, pageIndex: number, index: number, text: string): Promise<void> {
  const now = marks(d, pageIndex).notes.find((n) => n.index === index)
  if (!now?.editable) return fail('Bu notun yazısı değiştirilemiyor.')
  const own = now.kind === 'text' ? await lookOf(d.withPage(pageIndex, (p) => withAnnot(d, p, index, (a): Single => {
    const at = space(d, p)
    const { size, color } = textStyle(d, a)
    const [tip] = callout(d, a).map(([x, y]): Point => { const v = at.toView({ x, y, w: 0, h: 0 }); return [v.x, v.y] })
    let box = now.rect
    if (tip) box = d.withMem(16, (q) => {
      d.m.EPDFAnnot_GetRectangleDifferences(a, q, q + 4, q + 8, q + 12)
      const [l, t, r, b] = [0, 4, 8, 12].map((o) => d.view().getFloat32(q + o, true))
      const o = getRect(d, a)
      return at.toView({ x: o.x + l, y: o.y + b, w: o.w - l - r, h: o.h - t - b })
    })
    const boxed = !!colorOf(d, (r, g, b) => d.m.EPDFAnnot_GetColor(a, 0, r, g, b))
    const room = d.m.FPDF_GetPageWidthF(p) - box.x
    return { page: pageIndex, kind: 'text', color, text, size, x: box.x, y: box.y, width: Math.max(box.w, Math.min(boxed ? 180 : 260, room)), boxed, tip }
  })), d.withPage(pageIndex, (p) => rotation(d, p))) : null
  d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => {
    if (!setString(d, a, 'Contents', text)) fail('Not değiştirilemedi.')
    setString(d, a, 'M', today())
    if (own) setTextLook(d, a, space(d, page), own)
  }))
}

export function moveNote(d: PdfDocument, pageIndex: number, index: number, x: number, y: number): void {
  const now = marks(d, pageIndex).notes.find((n) => n.index === index)
  if (!now?.movable) return fail('Bu not taşınamıyor.')
  d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => {
    const old = getRect(d, a)
    const next = space(d, page).fromView({ ...now.rect, x, y })
    if (!setRect(d, a, next)) fail('Not taşınamadı.')
    const line = callout(d, a)
    if (line.length) floats(d, line.flatMap(([u, v]) => [u + next.x - old.x, v + next.y - old.y]), (p) => d.m.EPDFAnnot_SetCalloutLine(a, p, line.length))
  }))
}

/** Notu, açılır penceresi ve yanıtlarıyla birlikte siler. */
export function removeNote(d: PdfDocument, pageIndex: number, index: number): void {
  if (!marks(d, pageIndex).notes.some((n) => n.index === index)) fail('Bu öge belgede bulunamadı.')
  d.withPage(pageIndex, (page) => dropNote(d, page, index))
}
function dropNote(d: PdfDocument, page: number, index: number): void {
  const count = d.m.FPDFPage_GetAnnotCount(page)
  const to = (i: number, key: string): number => withAnnot(d, page, i, (a) => linked(d, page, a, key))
  // Tek düzeltme sayılan notlar (üstü çizilen yazı ile yerine yazılan) birlikte silinir.
  const main = withAnnot(d, page, index, (a) => d.m.EPDFAnnot_GetReplyType(a)) === GROUP ? to(index, 'IRT') : -1
  const gone = new Set(main >= 0 ? [index, main] : [index])
  for (let size = 0; size !== gone.size;) {
    size = gone.size
    for (let i = 0; i < count; i++) if (gone.has(to(i, 'IRT')) || gone.has(to(i, 'Parent'))) gone.add(i)
    for (const i of [...gone]) { const p = to(i, 'Popup'); if (p >= 0) gone.add(p) }
  }
  for (const i of [...gone].sort((a, b) => b - a)) if (!d.m.FPDFPage_RemoveAnnot(page, i)) fail('Not silinemedi.')
}

/** Yanıt, notun yerinde duran gizli bir nottur. */
export function reply(d: PdfDocument, e: Extract<Edit, { type: 'reply' }>): void {
  if (!e.text.trim()) return fail('Yanıt boş olamaz.')
  if (!marks(d, e.page).notes.some((n) => n.index === e.index)) return fail('Bu not belgede bulunamadı.')
  d.withPage(e.page, (page) => withAnnot(d, page, e.index, (to) => {
    const a = d.m.EPDFPage_CreateAnnot(page, CODE.comment)
    if (!a) fail('Yanıt eklenemedi.')
    try {
      const r = getRect(d, to)
      setRect(d, a, { x: r.x, y: r.y + r.h - 20, w: 20, h: 20 })
      d.m.EPDFAnnot_SetColor(a, 0, 255, 209, 0)
      setString(d, a, 'Contents', e.text)
      sign(d, a, e.author)
      d.m.FPDFAnnot_SetFlags(a, PRINT | 2)
      if (!d.m.EPDFAnnot_SetLinkedAnnot(a, 'IRT', to) || !d.m.EPDFAnnot_SetReplyType(a, 1) || !d.m.EPDFAnnot_GenerateAppearance(a)) fail('Yanıt eklenemedi.')
    } finally { d.m.FPDFPage_CloseAnnot(a) }
  }))
}

/** Dışarıdan görünümsüz gelen notları çizer. Çizilemeyen not belgede kalır, öteki programlar onu gösterebilir. */
export async function dress(d: PdfDocument): Promise<void> {
  for (let p = 0; p < d.pageCount; p++) {
    const bare = d.withPage(p, (page) => {
      const at = space(d, page)
      const list: { index: number; kind: NoteKind; rect: Rect; text: string; size: number; color: Color; boxed: boolean }[] = []
      for (let i = 0; i < d.m.FPDFPage_GetAnnotCount(page); i++) withAnnot(d, page, i, (a) => {
        const kind = KINDS[d.m.FPDFAnnot_GetSubtype(a)]
        if (!kind || kind === 'file' || d.m.FPDFAnnot_GetAP(a, 0, 0, 0) > 2) return
        const own = colorOf(d, (r, g, b) => d.m.EPDFAnnot_GetColor(a, 0, r, g, b))
        const text = getString(d, a, 'Contents') || (kind === 'stamp' ? getString(d, a, 'Subj') || 'Damga' : '')
        list.push({ index: i, kind, rect: at.toView(getRect(d, a)), text, ...(kind === 'text' ? textStyle(d, a) : { size: 12, color: own ?? [160, 30, 30] as Color }), boxed: kind === 'text' && !!own })
      })
      return list
    })
    const turn = d.withPage(p, (page) => rotation(d, page))
    for (const b of bare) {
      const made = b.kind === 'text' || b.kind === 'stamp' ? await lookOf(b.kind === 'text' ? { kind: 'text', page: p, color: b.color, x: b.rect.x, y: b.rect.y, width: Math.max(b.size * 2, b.rect.w), text: b.text || ' ', size: b.size, boxed: b.boxed }
        : { kind: 'stamp', page: p, color: b.color, x: b.rect.x, y: b.rect.y, text: b.text }, turn).catch(() => null) : null
      d.withPage(p, (page) => withAnnot(d, page, b.index, (a) => { if (made) setLook(d, a, made.pdf); else d.m.EPDFAnnot_GenerateAppearance(a) }))
    }
  }
}

/** Alanları adına göre doldurur. */
export async function fillForm(d: PdfDocument, values: { name: string; value: string | string[] }[]): Promise<void> {
  const want = new Map(values.map((v) => [v.name, v.value]))
  let done = 0
  const texts = new Set<string>()
  for (let p = 0; p < d.pageCount; p++) for (const f of (await d.marks(p)).fields) {
    const v = want.get(f.name)
    if (v === undefined || f.readOnly) continue
    const text = Array.isArray(v) ? v[0] ?? '' : v
    let value: string | boolean = text
    if (f.kind === 'checkbox' || f.kind === 'radio') {
      const on = d.withPage(p, (page) => withAnnot(d, page, f.index, (a) => d.readUtf16((b, n) => d.m.FPDFAnnot_GetFormFieldExportValue(d.form, a, b, n))))
      value = text === on || (f.kind === 'checkbox' && /^(evet|yes|true|on|1|x)$/i.test(text))
      if (f.kind === 'radio' && !value) continue
      if (value === f.checked) { done++; continue }
    } else if (texts.has(f.name)) continue
    else texts.add(f.name)
    try { await setField(d, p, f.index, value); done++ } catch (e) { if (!(e instanceof PdfError)) throw e }
  }
  if (!done) fail('Dosyadaki adlar bu belgedeki alanlarla eşleşmiyor.')
}

/** Tanınan hesapları yeniler. Birbirine bağlı alanlar için değer değişmeyene kadar yinelenir. */
const calcs = new WeakMap<PdfDocument, { pages: number; list: { page: number; name: string; calc: Calc }[] }>()
export async function recalculate(d: PdfDocument): Promise<void> {
  if (!d.form) return
  let known = calcs.get(d)
  if (known?.pages !== d.pageCount) {
    known = { pages: d.pageCount, list: [] }
    for (let page = 0; page < d.pageCount; page++) d.withPage(page, (p) => {
      for (let i = 0; i < d.m.FPDFPage_GetAnnotCount(p); i++) withAnnot(d, p, i, (a) => {
        if (d.m.FPDFAnnot_GetSubtype(a) !== WIDGET) return
        const calc = parseCalc(script(d, a, CALCULATE))
        const name = d.readUtf16((b, n) => d.m.FPDFAnnot_GetFormFieldName(d.form, a, b, n))
        if (calc && !known!.list.some((x) => x.name === name)) known!.list.push({ page, name, calc })
      })
    })
    calcs.set(d, known)
  }
  if (!known.list.length) return
  const values = new Map<string, string>()
  for (let p = 0; p < d.pageCount; p++) for (const f of marks(d, p).fields) if (f.kind !== 'checkbox' && f.kind !== 'radio') values.set(f.name, f.value)
  else if (f.checked) values.set(f.name, f.value)
  const get = (name: string): string => values.get(name) ?? ''
  const changed = new Set<string>()
  for (let round = 0; round < 12; round++) {
    let moved = false
    for (const c of known.list) {
      const now = String(c.calc.run(get))
      if (values.get(c.name) === now || (values.get(c.name) !== '' && toNumber(values.get(c.name) ?? '') === Number(now))) continue
      values.set(c.name, now); changed.add(c.name); moved = true
    }
    if (!moved) break
  }
  for (const c of known.list) {
    if (!changed.has(c.name)) continue
    const f = marks(d, c.page).fields.find((x) => x.name === c.name)
    if (f) await setField(d, c.page, f.index, values.get(c.name)!, true)
  }
}

/** `own`: değeri MED-PDF hesapladı; salt okunur alana da yazılır. */
export async function setField(d: PdfDocument, pageIndex: number, index: number, value: string | boolean, own = false): Promise<void> {
  const f = (await d.marks(pageIndex)).fields.find((x) => x.index === index)
  if (!f) return fail('Form alanı bulunamadı.')
  if (f.readOnly && !own) return fail('Bu alan salt okunur.')
  if (f.kind === 'checkbox' || f.kind === 'radio') {
    d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => {
      const on = d.readUtf16((b, n) => d.m.FPDFAnnot_GetFormFieldExportValue(d.form, a, b, n))
      if (!d.withUtf16(value ? on : 'Off', (p) => d.m.EPDFAnnot_SetFormFieldValue(d.form, a, p))) fail('Alan işaretlenemedi.')
      if (d.m.FPDFAnnot_IsChecked(d.form, a) !== !!value) fail('Alan işaretlenemedi.')
    }))
    return
  }
  const text = String(value)
  if (f.maxLength && [...text].length > f.maxLength) fail(`Bu alana en çok ${f.maxLength} karakter yazılabilir.`)
  if ((f.kind === 'list' || (f.kind === 'combo' && !f.editable)) && text && !f.options.includes(text)) fail('Bu seçenek listede yok.')
  const name = (a: number): string => d.readUtf16((b, n) => d.m.FPDFAnnot_GetFormFieldName(d.form, a, b, n))
  const { id, copies } = d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => ({ id: name(a), copies: d.m.FPDFAnnot_GetFormControlCount(d.form, a) })))
  const format = d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => script(d, a, FORMAT)))
  const shown = f.kind === 'text' && /\d/.test(text) && /^\s*AF(Number|Percent)_Format/.test(format) ? formatNumber(toNumber(text), format) : text
  // Aynı alan başka sayfalarda da görünüyorsa hepsi birlikte yenilenir.
  const { turns, aligns } = await d.fieldDetails()
  const places: { page: number; index: number; pdf: Uint8Array }[] = []
  for (let p = copies > 1 ? 0 : pageIndex; p < (copies > 1 ? d.pageCount : pageIndex + 1); p++) {
    const found = d.withPage(p, (page) => {
      const list: { index: number; box: { w: number; h: number; rotate: number }; style: FieldStyle }[] = []
      for (let i = 0; i < d.m.FPDFPage_GetAnnotCount(page); i++) withAnnot(d, page, i, (a) => {
        if (d.m.FPDFAnnot_GetSubtype(a) !== WIDGET || name(a) !== id) return
        const r = getRect(d, a)
        list.push({ index: i, box: { w: r.w, h: r.h, rotate: turns.get(d.m.EPDFAnnot_GetObjectNumber(a)) ?? 0 }, style: ((s) => ({ ...s, align: s.align || (aligns.get(id) ?? 0) }))(fieldStyle(d, a, f)) })
      })
      return list
    })
    for (const x of found) places.push({ page: p, index: x.index, pdf: await look(fieldLook(shown, x.box, x.style)) })
  }
  d.withPage(pageIndex, (page) => withAnnot(d, page, index, (a) => {
    if (!d.withUtf16(text, (p) => d.m.EPDFAnnot_SetFormFieldValue(d.form, a, p))) fail('Alana yazılamadı.')
  }))
  for (const x of places) d.withPage(x.page, (page) => withAnnot(d, page, x.index, (a) => setLook(d, a, x.pdf)))
}

function fieldStyle(d: PdfDocument, a: number, f: Field): FieldStyle {
  const flags = d.m.FPDFAnnot_GetFormFieldFlags(d.form, a)
  return {
    color: colorOf(d, (r, g, b) => d.m.FPDFAnnot_GetFontColor(d.form, a, r, g, b)) ?? [0, 0, 0],
    size: number(d, (p) => d.m.FPDFAnnot_GetFontSize(d.form, a, p)),
    align: d.m.EPDFAnnot_GetTextAlignment(a),
    border: colorOf(d, (r, g, b) => d.m.EPDFAnnot_GetMKColor(a, 0, r, g, b)),
    background: colorOf(d, (r, g, b) => d.m.EPDFAnnot_GetMKColor(a, 1, r, g, b)),
    borderWidth: d.withMem(4, (p) => { d.view().setFloat32(p, 1, true); d.m.EPDFAnnot_GetBorderStyle(a, p); return d.view().getFloat32(p, true) }),
    multiline: f.multiline, password: f.password, comb: f.kind === 'text' && flags & 1 << 24 ? f.maxLength ?? 0 : 0,
    options: f.kind === 'list' ? f.options : null
  }
}
