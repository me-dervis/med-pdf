/** Sayfa içeriğini değiştiren işler: katman, bağlantı, yer imi, kırpma, karartma, küçültme. */
import { blockEdit, lift } from './blocks'
import jpeg from 'jpeg-js'
import type { ContentEdit, PageLink, Rect } from '../shared/types'
import { PdfDocument, PdfError } from './pdf-document'
import { moveAt, removeAt, replaceText } from './text-edit'

const fail = (text: string): never => { throw new PdfError('FAILED', text) }
export const OBJ = { text: 1, path: 2, image: 3, shading: 4, form: 5 }
const LINK = 2
export type At = (x: number, y: number) => [number, number]

/** Ekranda görünen (sol üst kökenli) noktayı sayfanın kendi koordinatına çevirir. */
export function withAt<T>(d: PdfDocument, page: number, fn: (at: At, w: number, h: number) => T): T {
  const K = 100
  const w = d.m.FPDF_GetPageWidthF(page)
  const h = d.m.FPDF_GetPageHeightF(page)
  return d.withMem(16, (p) => fn((x, y) => {
    d.m.FPDF_DeviceToPage(page, 0, 0, Math.round(w * K), Math.round(h * K), 0, Math.round(x * K), Math.round(y * K), p, p + 8)
    return [d.view().getFloat64(p, true), d.view().getFloat64(p + 8, true)]
  }, w, h))
}
const toUser = (at: At, r: Rect): { l: number; b: number; r: number; t: number } => {
  const [x1, y1] = at(r.x, r.y)
  const [x2, y2] = at(r.x + r.w, r.y + r.h)
  return { l: Math.min(x1, x2), b: Math.min(y1, y2), r: Math.max(x1, x2), t: Math.max(y1, y2) }
}
/** FS_RECTF sırası: sol, üst, sağ, alt. */
const withRect = <T>(d: PdfDocument, r: { l: number; b: number; r: number; t: number }, fn: (p: number) => T): T => d.withMem(16, (p) => {
  ;[r.l, r.t, r.r, r.b].forEach((n, i) => d.view().setFloat32(p + i * 4, n, true))
  return fn(p)
})
export function bounds(d: PdfDocument, obj: number): { l: number; b: number; r: number; t: number } | null {
  return d.withMem(16, (p) => d.m.FPDFPageObj_GetBounds(obj, p, p + 4, p + 8, p + 12)
    ? { l: d.view().getFloat32(p, true), b: d.view().getFloat32(p + 4, true), r: d.view().getFloat32(p + 8, true), t: d.view().getFloat32(p + 12, true) } : null)
}
export const objects = (d: PdfDocument, page: number): number[] => Array.from({ length: d.m.FPDFPage_CountObjects(page) }, (_, i) => d.m.FPDFPage_GetObject(page, i))
export const commit = (d: PdfDocument, page: number): void => { if (!d.m.FPDFPage_GenerateContent(page)) fail('Sayfa güncellenemedi.') }
export const markName = (d: PdfDocument, obj: number): string => {
  for (let i = 0; i < d.m.FPDFPageObj_CountMarks(obj); i++) {
    const mark = d.m.FPDFPageObj_GetMark(obj, i)
    const name = d.withMem(4, (n) => d.withMem(128, (p) => {
      if (!d.m.FPDFPageObjMark_GetName(mark, p, 128, n)) return ''
      const len = d.view().getUint32(n, true)
      return new TextDecoder('utf-16le').decode(d.bytes(p, Math.max(0, len - 2)))
    }))
    if (name.startsWith('MEDPDF')) return name
  }
  return ''
}

export function contentEdit(d: PdfDocument, e: ContentEdit): void {
  const { m, doc } = d
  const check = (i: number): void => { if (!Number.isInteger(i) || i < 0 || i >= d.pageCount) fail('Sayfa bulunamadı.') }
  switch (e.type) {
    case 'blank': {
      const page = m.FPDFPage_New(doc, Math.min(Math.max(0, e.at), d.pageCount), e.w, e.h)
      if (!page) fail('Boş sayfa eklenemedi.')
      m.FPDFPage_GenerateContent(page)
      m.FPDF_ClosePage(page)
      return
    }
    case 'overlay': {
      const other = PdfDocument.open(m, e.pdf)
      const ready = new Map<number, number>()
      try {
        for (const { page: n, source } of e.pages) {
          check(n)
          d.withPage(n, (page) => withAt(d, page, (at, w, h) => {
            let x = ready.get(source)
            if (!x) { x = m.FPDF_NewXObjectFromPage(doc, other.doc, source); if (!x) fail('Katman eklenemedi.'); ready.set(source, x) }
            const obj = m.FPDF_NewFormObjectFromXObject(x)
            if (!obj) fail('Katman eklenemedi.')
            const [ox, oy] = at(0, h)
            const [ax, ay] = at(w, h)
            const [bx, by] = at(0, 0)
            d.withMem(24, (p) => {
              ;[(ax - ox) / w, (ay - oy) / w, (bx - ox) / h, (by - oy) / h, ox, oy].forEach((v, i) => d.view().setFloat32(p + i * 4, v, true))
              m.FPDFPageObj_SetMatrix(obj, p)
            })
            m.FPDFPageObj_AddMark(obj, `MEDPDF_${e.tag}`)
            if (e.under) m.FPDFPage_InsertObjectAtIndex(page, obj, 0)
            else m.FPDFPage_InsertObject(page, obj)
            commit(d, page)
          }))
        }
      } finally { for (const x of ready.values()) m.FPDF_CloseXObject(x); other.close() }
      return
    }
    case 'removeOverlay': {
      let n = 0
      for (const i of e.pages) d.withPage(i, (page) => {
        const own = objects(d, page).filter((o) => m.FPDFPageObj_CountMarks(o) && markName(d, o) === `MEDPDF_${e.tag}`)
        for (const o of own) if (m.FPDFPage_RemoveObject(page, o)) { m.FPDFPageObj_Destroy(o); n++ }
        if (own.length) commit(d, page)
      })
      if (!n && !e.quiet) fail('Bu sayfalarda MED-PDF ile eklenmiş böyle bir içerik yok.')
      return
    }
    case 'crop':
      for (const i of e.pages) { check(i); d.withPage(i, (page) => withAt(d, page, (at, w, h) => {
        if (!e.rect && !e.margins) {
          d.withMem(16, (p) => { if (m.FPDFPage_GetMediaBox(page, p, p + 4, p + 8, p + 12)) { const v = [0, 4, 8, 12].map((o) => d.view().getFloat32(p + o, true)); m.FPDFPage_SetCropBox(page, v[0], v[1], v[2], v[3]) } })
          return
        }
        const g = e.margins
        const r = e.rect ?? { x: g!.left, y: g!.top, w: w - g!.left - g!.right, h: h - g!.top - g!.bottom }
        const x = Math.max(0, r.x), y = Math.max(0, r.y)
        const seen = { x, y, w: Math.min(w, r.x + r.w) - x, h: Math.min(h, r.y + r.h) - y }
        if (seen.w < 10 || seen.h < 10) fail(`${i + 1}. sayfa için kırpma alanı çok küçük.`)
        const u = toUser(at, seen)
        m.FPDFPage_SetCropBox(page, u.l, u.b, u.r, u.t)
      })) }
      return
    case 'box':
      for (const i of e.pages) { check(i); d.withPage(i, (page) => d.withMem(16, (p) => {
        if (!m.FPDFPage_GetCropBox(page, p, p + 4, p + 8, p + 12) && !m.FPDFPage_GetMediaBox(page, p, p + 4, p + 8, p + 12)) fail('Sayfanın sınırları okunamadı.')
        const [l, b, r, t] = [0, 4, 8, 12].map((o) => d.view().getFloat32(p + o, true))
        const s = e.inset
        if (r - l - 2 * s < 10 || t - b - 2 * s < 10) fail('Pay sayfaya sığmıyor.')
        const set = { trim: m.FPDFPage_SetTrimBox, bleed: m.FPDFPage_SetBleedBox, art: m.FPDFPage_SetArtBox }[e.box]
        set(page, l + s, b + s, r - s, t - s)
      })) }
      return
    case 'links':
      for (const { page: n, rect, uri, target } of e.items) { check(n); d.withPage(n, (page) => withAt(d, page, (at) => {
        const annot = m.EPDFPage_CreateAnnot(page, LINK)
        if (!annot) fail('Bağlantı eklenemedi.')
        try {
          withRect(d, toUser(at, rect), (p) => m.FPDFAnnot_SetRect(annot, p))
          m.FPDFAnnot_SetBorder(annot, 0, 0, 0)
          let action: number
          if (uri !== undefined) action = m.EPDFAction_CreateURI(doc, uri)
          else { check(target!); action = d.withPage(target!, (to) => m.EPDFAction_CreateGoTo(doc, m.EPDFDest_CreateXYZ(to, true, 0, true, m.FPDF_GetPageHeightF(to), false, 0))) }
          if (!action || !m.EPDFAnnot_SetAction(annot, action)) fail('Bağlantı eklenemedi.')
        } finally { m.FPDFPage_CloseAnnot(annot) }
      })) }
      return
    case 'unlink':
      for (const i of e.pages) d.withPage(i, (page) => {
        for (let k = m.FPDFPage_GetAnnotCount(page) - 1; k >= 0; k--) {
          const a = m.FPDFPage_GetAnnot(page, k)
          const link = m.FPDFAnnot_GetSubtype(a) === LINK
          m.FPDFPage_CloseAnnot(a)
          if (link) m.FPDFPage_RemoveAnnot(page, k)
        }
      })
      return
    case 'bookmark': return bookmark(d, e)
    case 'meta':
      for (const [k, v] of Object.entries(e.values)) d.withUtf16(v, (p) => { if (!m.EPDF_SetMetaText(doc, k, p)) fail('Belge bilgisi yazılamadı.') })
      return
    case 'redact': return redact(d, e.items)
    case 'shrink': return shrink(d, e.dpi, e.quality)
    case 'flatten':
      for (const i of e.pages) d.withPage(i, (page) => { if (m.FPDFPage_Flatten(page, 0) === 0) fail('Sayfa düzleştirilemedi.') })
      return
    case 'straighten': check(e.page); return straighten(d, e.page, e.angle)
    case 'cleanScan': for (const i of e.pages) { check(i); rasterize(d, i, 200, (data, w, h) => whiten(data, w, h, e.mode)) } return
    case 'replaceText': check(e.page); return replaceText(d, e)
    case 'removeAt': check(e.page); return removeAt(d, e)
    case 'moveAt': check(e.page); return moveAt(d, e)
    case 'block': case 'addText': check(e.page); return blockEdit(d, e)
    case 'lift': check(e.page); return lift(d, e)
    case 'removeObject': return d.withPage(e.page, (page) => {
      const o = m.FPDFPage_GetObject(page, e.index)
      if (!o || !m.FPDFPage_RemoveObject(page, o)) fail('Nesne silinemedi.')
      m.FPDFPageObj_Destroy(o)
      commit(d, page)
    })
  }
}

function bookmark(d: PdfDocument, e: Extract<ContentEdit, { type: 'bookmark' }>): void {
  const { m, doc } = d
  const walk = (path: number[]): number => {
    let at = 0
    for (const i of path) {
      at = m.FPDFBookmark_GetFirstChild(doc, at)
      for (let k = 0; k < i && at; k++) at = m.FPDFBookmark_GetNextSibling(doc, at)
      if (!at) fail('Yer imi bulunamadı.')
    }
    return at
  }
  const aim = (b: number, page: number, y: number): void => d.withPage(page, (p) => withAt(d, p, (at) => {
    const dest = m.EPDFDest_CreateXYZ(p, true, 0, true, at(0, y)[1], false, 0)
    if (!dest || !m.EPDFBookmark_SetDest(doc, b, dest)) fail('Yer imi eklenemedi.')
  }))
  if (e.op === 'add') {
    for (const it of e.items) {
      const parent = it.parent ? walk(it.parent) : 0
      const b = d.withUtf16(it.title, (t) => parent ? m.EPDFBookmark_AppendChild(doc, parent, t) : m.EPDFBookmark_Create(doc, t))
      if (!b) fail('Yer imi eklenemedi.')
      aim(b, it.page, it.y ?? 0)
    }
  } else if (e.op === 'rename') d.withUtf16(e.title, (t) => { if (!m.EPDFBookmark_SetTitle(walk(e.path), t)) fail('Ad değiştirilemedi.') })
  else if (e.op === 'aim') aim(walk(e.path), e.page, e.y)
  else if (!m.EPDFBookmark_Delete(doc, walk(e.path))) fail('Yer imi silinemedi.')
}

function straighten(d: PdfDocument, index: number, angle: number): void {
  d.withPage(index, (page) => withAt(d, page, (at, w, h) => {
    const [cx, cy] = at(w / 2, h / 2)
    const a = (-angle * Math.PI) / 180
    const [cos, sin] = [Math.cos(a), Math.sin(a)]
    for (const o of objects(d, page)) d.m.FPDFPageObj_Transform(o, cos, sin, -sin, cos, cx - cx * cos + cy * sin, cy - cx * sin - cy * cos)
    commit(d, page)
  }))
}

/** Gölge ve sararmayı siler: her bölgenin zemin parlaklığı bulunur, pikseller ona göre açılır. */
export function whiten(data: Uint8Array, w: number, h: number, mode: 'color' | 'gray' | 'bw'): void {
  const S = 32
  const [gw, gh] = [Math.ceil(w / S) + 1, Math.ceil(h / S) + 1]
  const ground = new Float32Array(gw * gh)
  const light = (o: number): number => data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const v: number[] = []
    for (let y = Math.max(0, gy * S - S); y < Math.min(h, gy * S + S); y += 4) for (let x = Math.max(0, gx * S - S); x < Math.min(w, gx * S + S); x += 4) v.push(light((y * w + x) * 4))
    v.sort((a, b) => a - b)
    // Koyu bir resmin içi zemin sanılmasın diye alt sınır konur.
    ground[gy * gw + gx] = Math.max(150, v[Math.floor(v.length * 0.85)] ?? 255)
  }
  for (let y = 0; y < h; y++) {
    const [gy, fy] = [Math.floor(y / S), (y % S) / S]
    for (let x = 0; x < w; x++) {
      const [gx, fx] = [Math.floor(x / S), (x % S) / S]
      const i = gy * gw + gx
      const g = (ground[i] * (1 - fx) + ground[i + 1] * fx) * (1 - fy) + (ground[i + gw] * (1 - fx) + ground[i + gw + 1] * fx) * fy
      const o = (y * w + x) * 4
      const fix = (v: number): number => Math.max(0, Math.min(255, ((v / g) * 255 - 20) * (255 / 220)))
      if (mode === 'color') { data[o] = fix(data[o]); data[o + 1] = fix(data[o + 1]); data[o + 2] = fix(data[o + 2]) }
      else { const l = fix(light(o)); data[o] = data[o + 1] = data[o + 2] = mode === 'bw' ? (l > 150 ? 255 : 0) : l }
    }
  }
}

type Paint = (data: Uint8Array, w: number, h: number, scale: number) => void
/** Sayfanın bütün içeriğini tek bir görüntüyle değiştirir; altta metin ya da çizim kalmaz. */
export function rasterize(d: PdfDocument, index: number, dpi: number, paint?: Paint, keepNotes = false): void { onlyPicture(d, index, picture(d, index, dpi, paint, keepNotes), keepNotes) }
/** Sayfanın görüntüsü, üstüne `paint` uygulanmış JPEG olarak. */
export function picture(d: PdfDocument, index: number, dpi: number, paint?: Paint, bare = false): Uint8Array {
  const bmp = d.render(index, dpi / 72, true, false, bare)
  paint?.(bmp.data, bmp.width, bmp.height, dpi / 72)
  return jpeg.encode({ data: Buffer.from(bmp.data.buffer, bmp.data.byteOffset, bmp.data.length), width: bmp.width, height: bmp.height }, 88).data
}
/** Sayfanın bütün içeriği yerine verilen görüntüyü koyar. */
export const onlyPicture = (d: PdfDocument, index: number, jpg: Uint8Array, keepNotes: boolean): void => d.withPage(index, (page) => { layPicture(d, page, jpg, keepNotes); commit(d, page) })
/** Sayfa henüz yazılmaz: her yazışta PDFium bütün belgeyi baştan tarar. */
export function layPicture(d: PdfDocument, page: number, jpg: Uint8Array, keepNotes: boolean): void {
  const { m } = d
  withAt(d, page, (at, w, h) => {
    if (!keepNotes) for (let k = m.FPDFPage_GetAnnotCount(page) - 1; k >= 0; k--) m.FPDFPage_RemoveAnnot(page, k)
    for (const o of objects(d, page)) if (m.FPDFPage_RemoveObject(page, o)) m.FPDFPageObj_Destroy(o)
    const obj = m.FPDFPageObj_NewImageObj(d.doc)
    if (!d.withBytes(jpg, (p) => m.EPDFImageObj_SetJpeg(0, 0, obj, p, jpg.length))) fail('Sayfa görüntüsü eklenemedi.')
    const [ox, oy] = at(0, h)
    const [ax, ay] = at(w, h)
    const [bx, by] = at(0, 0)
    m.FPDFImageObj_SetMatrix(obj, ax - ox, ay - oy, bx - ox, by - oy, ox, oy)
    m.FPDFPage_InsertObject(page, obj)
  })
}

/**
 * Kalıcı karartma. Alanda yalnızca metin varsa harfler silinir ve üstüne siyah kutu konur. Resim, çizim ya da iç içe
 * içerik varsa neyin görünür kaldığından emin olunamayacağı için sayfanın tamamı görüntüye çevrilir.
 */
function redact(d: PdfDocument, items: { page: number; rect: Rect }[]): void {
  const { m } = d
  for (const index of new Set(items.map((i) => i.page))) {
    const rects = items.filter((i) => i.page === index).map((i) => i.rect)
    let clean = d.withPage(index, (page) => withAt(d, page, (at) => {
      const areas = rects.map((r) => toUser(at, r))
      const over = (o: number): boolean => { const b = bounds(d, o); return !b || areas.some((a) => a.l < b.r && b.l < a.r && a.b < b.t && b.b < a.t) }
      if (objects(d, page).some((o) => m.FPDFPageObj_GetType(o) !== OBJ.text && over(o)) || m.FPDFPage_GetAnnotCount(page) > 0) return false
      for (const a of areas) if (!withRect(d, a, (p) => m.EPDFText_RedactInRect(page, p, true, false))) return false
      commit(d, page)
      return true
    }))
    // Silindiği varsayılmaz, bakılır: alanda hâlâ harf varsa sayfa görüntüye çevrilir.
    if (clean) clean = !hidden(d, index, rects)
    if (clean) d.withPage(index, (page) => withAt(d, page, (at) => {
      for (const r of rects) {
        const u = toUser(at, r)
        const box = m.FPDFPageObj_CreateNewRect(u.l, u.b, u.r - u.l, u.t - u.b)
        m.FPDFPageObj_SetFillColor(box, 0, 0, 0, 255)
        m.FPDFPath_SetDrawMode(box, 1, false)
        m.FPDFPage_InsertObject(page, box)
      }
      commit(d, page)
    }))
    else rasterize(d, index, 200, (data, w, h, s) => {
      for (const r of rects) for (let y = Math.max(0, Math.floor(r.y * s)); y < Math.min(h, Math.ceil((r.y + r.h) * s)); y++)
        for (let x = Math.max(0, Math.floor(r.x * s)); x < Math.min(w, Math.ceil((r.x + r.w) * s)); x++) data.set([0, 0, 0, 255], (y * w + x) * 4)
    })
  }
}
/** Alanın içinde orta noktası kalan bir harf var mı. */
const hidden = (d: PdfDocument, index: number, rects: Rect[]): boolean =>
  d.charBoxes(index).some((c) => rects.some((r) => c.x + c.w / 2 > r.x && c.x + c.w / 2 < r.x + r.w && c.y + c.h / 2 > r.y && c.y + c.h / 2 < r.y + r.h))

function shrink(d: PdfDocument, dpi: number, quality: number): void {
  const { m } = d
  for (let i = 0; i < d.pageCount; i++) d.withPage(i, (page) => {
    let touched = false
    for (const o of objects(d, page)) {
      if (m.FPDFPageObj_GetType(o) !== OBJ.image || m.FPDFPageObj_HasTransparency(o)) continue
      const b = bounds(d, o)
      const bmp = b && m.FPDFImageObj_GetBitmap(o)
      if (!b || !bmp) continue
      try {
        const [w, h, stride, kind] = [m.FPDFBitmap_GetWidth(bmp), m.FPDFBitmap_GetHeight(bmp), m.FPDFBitmap_GetStride(bmp), m.FPDFBitmap_GetFormat(bmp)]
        const px = [0, 1, 3, 4, 4][kind]
        // Küçük resimler ve tek renkli taramalar yeniden sıkıştırılınca büyür ya da bozulur.
        if (!px || w * h < 10_000 || m.FPDFImageObj_GetImageDataRaw(o, 0, 0) < 8_000) continue
        const bits = d.withMem(64, (p) => m.FPDFImageObj_GetImageMetadata(o, page, p) ? d.view().getUint32(p + 16, true) : 8)
        if (bits === 1) continue
        const scale = Math.min(1, (dpi / 72) * Math.max((b.r - b.l) / w, (b.t - b.b) / h))
        const [nw, nh] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))]
        const src = d.bytes(m.FPDFBitmap_GetBuffer(bmp), stride * h)
        const out = Buffer.alloc(nw * nh * 4, 255)
        for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
          // Kutu ortalaması: küçültürken yazı kenarları kırılmaz.
          const [x0, x1, y0, y1] = [Math.floor(x * w / nw), Math.max(Math.floor(x * w / nw) + 1, Math.floor((x + 1) * w / nw)), Math.floor(y * h / nh), Math.max(Math.floor(y * h / nh) + 1, Math.floor((y + 1) * h / nh))]
          let r = 0, g = 0, bl = 0, n = 0
          for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const q = yy * stride + xx * px; if (px === 1) { r += src[q]; g += src[q]; bl += src[q] } else { bl += src[q]; g += src[q + 1]; r += src[q + 2] } n++ }
          out[(y * nw + x) * 4] = r / n; out[(y * nw + x) * 4 + 1] = g / n; out[(y * nw + x) * 4 + 2] = bl / n
        }
        const jpg = jpeg.encode({ data: out, width: nw, height: nh }, quality).data
        if (jpg.length >= m.FPDFImageObj_GetImageDataRaw(o, 0, 0) * 0.95) continue
        if (d.withBytes(jpg, (p) => m.EPDFImageObj_SetJpeg(0, 0, o, p, jpg.length))) touched = true
      } finally { m.FPDFBitmap_Destroy(bmp) }
    }
    if (touched) commit(d, page)
  })
}

export function links(d: PdfDocument, index: number): PageLink[] {
  const { m, doc } = d
  return d.withPage(index, (page) => {
    const list: PageLink[] = []
    for (let k = 0; k < m.FPDFPage_GetAnnotCount(page); k++) {
      const a = m.FPDFPage_GetAnnot(page, k)
      if (!a) continue
      try {
        if (m.FPDFAnnot_GetSubtype(a) !== LINK) continue
        const link = m.FPDFAnnot_GetLink(a)
        const action = m.FPDFLink_GetAction(link)
        const dest = m.FPDFLink_GetDest(doc, link) || (action && m.FPDFAction_GetDest(doc, action))
        const to = dest ? m.FPDFDest_GetDestPageIndex(doc, dest) : -1
        const n = action ? m.FPDFAction_GetURIPath(doc, action, 0, 0) : 0
        const uri = n > 1 ? d.withMem(n, (p) => { m.FPDFAction_GetURIPath(doc, action, p, n); return new TextDecoder().decode(d.bytes(p, n - 1)) }) : null
        if (to < 0 && !uri) continue
        const rect = d.annotRect(page, a)
        if (rect) list.push({ rect, page: to >= 0 ? to : null, uri })
      } finally { m.FPDFPage_CloseAnnot(a) }
    }
    return list
  })
}

/** Metnin içindeki, henüz bağlantı olmayan internet adresleri. */
export function webLinks(d: PdfDocument, index: number): { rect: Rect; uri: string }[] {
  const { m } = d
  const have = links(d, index)
  return d.withText(index, (page, tp) => {
    const out: { rect: Rect; uri: string }[] = []
    const w = m.FPDFLink_LoadWebLinks(tp)
    try {
      for (let i = 0; i < m.FPDFLink_CountWebLinks(w); i++) {
        const n = m.FPDFLink_GetURL(w, i, 0, 0)
        const uri = d.withMem(n * 2, (p) => { m.FPDFLink_GetURL(w, i, p, n); return new TextDecoder('utf-16le').decode(d.bytes(p, (n - 1) * 2)) })
        for (let r = 0; r < m.FPDFLink_CountRects(w, i); r++) d.withMem(32, (p) => {
          if (!m.FPDFLink_GetRect(w, i, r, p, p + 8, p + 16, p + 24)) return
          const [l, t, rr, b] = [0, 8, 16, 24].map((o) => d.view().getFloat64(p + o, true))
          const rect = d.toSeen(page, l, t, rr, b)
          if (!have.some((h) => Math.abs(h.rect.x - rect.x) < 3 && Math.abs(h.rect.y - rect.y) < 3)) out.push({ rect, uri })
        })
      }
    } finally { m.FPDFLink_CloseWebLinks(w) }
    return out
  })
}
