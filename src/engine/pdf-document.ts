import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium'
import { layout, textOf } from '../worker/layout'
import type { Attachment, Bitmap, DocInfo, EditPage, Edit, NoteItem, OutlineItem, PageLink, PageMarks, Properties, RawSignature, ReadBlock, Rect, SearchHit, TextLine, TextRun } from '../shared/types'
import { readDetails, type FieldDetails } from './field-details'
import { collect, openSource } from './file-io'
import { contentEdit, links, webLinks } from './content'
import { editPage } from './blocks'
import { lineAt } from './text-edit'
import { mend, mended, readDotted, readDrawn, type Dotted, type Drawn } from './mend'
import { FIND, findAll, MAX_HITS, type FindOptions } from '../shared/match'
import { addNotes, attachNote, dress, erase, fillForm, marks, moveNote, recalculate, removeNote, reply, setField, setNoteText } from './annotations'

export class PdfError extends Error {
  constructor(public code: 'PASSWORD' | 'INVALID' | 'FAILED', message: string) { super(message) }
}

const RENDER_FLAGS = 0x01 /* ek açıklamalar */ | 0x10 /* RGBA sırası */
const PRINT_FLAG = 0x800
const LCD_FLAG = 0x02
/** Görüntüyü yarı boya indirir; her nokta dört komşusunun ortalamasıdır. */
function halve(from: Uint8Array, w: number, h: number): Uint8Array {
  const to = new Uint8Array(w * h * 4)
  const line = w * 8
  for (let y = 0, o = 0; y < h; y++) for (let x = 0, i = y * 2 * line; x < w; x++, i += 8, o += 4) {
    for (let c = 0; c < 3; c++) to[o + c] = (from[i + c] + from[i + 4 + c] + from[i + line + c] + from[i + line + 4 + c] + 2) >> 2
    to[o + 3] = 255
  }
  return to
}
const SAVE_INCREMENTAL = 1
const SAVE_FULL = 2
const ANNOT_FILE_ATTACHMENT = 17
const MAX_PIXELS = 40_000_000

/** Bellek büyüyünce dizi yenilenir; bu yüzden her kullanımda modülden okunur. */
const heap = (m: WrappedPdfiumModule): Uint8Array => (m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8

let starved = false
/** PDFium bellek bulamadığı için mi durdu? */
export const outOfMemory = (): boolean => starved

let modulePromise: Promise<WrappedPdfiumModule> | undefined

export function loadPdfium(wasm: Uint8Array): Promise<WrappedPdfiumModule> {
  modulePromise ??= init({ wasmBinary: wasm.slice().buffer, printErr: (text: string) => { starved ||= /enlarge memory|grow the heap/.test(text); console.error(text) } } as never).then((m) => {
    m.PDFiumExt_Init()
    return m
  })
  return modulePromise
}

interface Letter { code: number; /** Yanlış okunan bir "i". */ fix: boolean; l: number; r: number; t: number; b: number; /** Öncesinde boşluk ya da satır sonu var. */ gap: boolean }
/** Metnin her harfini sayfadaki yeriyle eşler; eşleşmeyen ya da soldan sağa gitmeyen satırda sonuç yoktur. */
function edges(text: string, letters: Letter[], left: number, right: number): number[] | undefined {
  const out: number[] = []
  let i = 0
  let end = left
  for (const c of text) {
    const seen = c.trim() !== ''
    if (seen) {
      const at = letters[i++]
      if (!at || at.code !== c.codePointAt(0) || at.l < end - 3) return undefined
      out.push(Math.max(0, at.l - left))
      end = at.r
    } else out.push(end - left)
    if (c.length > 1) out.push(out.at(-1)!)
  }
  if (i !== letters.length) return undefined
  return [...out, Math.max(end, right) - left]
}

/** "D:20261224153000+03'00'" biçimi; eksik parçalar en küçük değeri alır, dilim yoksa yerel saat sayılır. */
export function pdfDate(s: string): number | null {
  const m = /^(?:D:)?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:(Z)|([+-])(\d\d)'?(\d\d)?)?/.exec(s.trim())
  if (!m) return null
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map((x, i) => x === undefined ? (i === 1 || i === 2 ? 1 : 0) : Number(x))
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null
  if (!m[7] && !m[8]) return new Date(y, mo - 1, d, h, mi, se).getTime()
  const shift = m[8] ? (Number(m[9]) * 60 + Number(m[10] ?? 0)) * (m[8] === '+' ? 1 : -1) : 0
  return Date.UTC(y, mo - 1, d, h, mi, se) - shift * 60_000
}

/** Tek bir PDF'in PDFium üzerindeki sahibi. Bütün wasm belleği burada ayrılıp bırakılır. */
export class PdfDocument {
  private constructor(
    readonly m: WrappedPdfiumModule,
    readonly doc: number,
    private file: NonNullable<ReturnType<typeof openSource>>,
    private formInfo: number,
    readonly form: number,
    private password: string
  ) {}
  private details: Promise<FieldDetails> | undefined
  private dots = new Map<string, { dot: Dotted | null; drawn?: Drawn | null }>()

  static open(m: WrappedPdfiumModule, bytes: Uint8Array, password = ''): PdfDocument {
    const file = openSource(m, bytes)
    if (!file) throw new PdfError('FAILED', 'Bu dosya için yeterli bellek yok.')
    const doc = m.FPDF_LoadCustomDocument(file.ptr, password)
    if (!doc) {
      const code = m.FPDF_GetLastError()
      file.release()
      if (code === 4) throw new PdfError('PASSWORD', 'Bu PDF parolayla korunuyor.')
      if (code === 5) throw new PdfError('INVALID', 'Bu PDF desteklenmeyen bir şifreleme kullanıyor.')
      throw new PdfError('INVALID', 'Dosya geçerli bir PDF değil ya da onarılamayacak kadar hasarlı.')
    }
    const info = m.PDFiumExt_OpenFormFillInfo()
    const form = m.PDFiumExt_InitFormFillEnvironment(doc, info)
    return new PdfDocument(m, doc, file, info, form, password)
  }

  close(): void {
    if (this.form) this.m.PDFiumExt_ExitFormFillEnvironment(this.form)
    this.m.PDFiumExt_CloseFormFillInfo(this.formInfo)
    this.m.FPDF_CloseDocument(this.doc)
    this.file.release()
  }

  private added = 0
  /** Belgenin açıldığı baytlar. */
  get source(): Uint8Array { return this.file.source.bytes }
  /** Belge kapanana dek bellekte kalan veri: okunan görüntüler ve eklenenler. */
  get held(): number { return this.file.source.read + this.added }

  // --- bellek yardımcıları (annotations.ts de kullanır)

  private alloc(size: number): number {
    const p = this.m.pdfium.wasmExports.malloc(Math.max(size, 1))
    if (!p) throw new PdfError('FAILED', 'Bellek yetersiz.')
    return p
  }
  private free(p: number): void { this.m.pdfium.wasmExports.free(p) }

  view(): DataView { return new DataView(heap(this.m).buffer) }

  withMem<T>(size: number, fn: (p: number) => T): T {
    const p = this.alloc(size)
    try { return fn(p) } finally { this.free(p) }
  }
  /** Bellekten kopya. */
  bytes(p: number, n: number): Uint8Array { return heap(this.m).slice(p, p + n) }
  withBytes<T>(b: Uint8Array, fn: (p: number) => T): T { this.added += b.length; return this.withMem(b.length, (p) => { heap(this.m).set(b, p); return fn(p) }) }
  withUtf16<T>(s: string, fn: (p: number) => T): T {
    return this.withMem((s.length + 1) * 2, (p) => {
      const v = this.view()
      for (let i = 0; i < s.length; i++) v.setUint16(p + i * 2, s.charCodeAt(i), true)
      v.setUint16(p + s.length * 2, 0, true)
      return fn(p)
    })
  }
  /** PDFium'un "önce boyutu sor, sonra doldur" düzenindeki UTF-16 metinleri. */
  readUtf16(call: (buf: number, len: number) => number): string {
    const len = call(0, 0)
    if (len <= 2) return ''
    return this.withMem(len, (p) => {
      call(p, len)
      return new TextDecoder('utf-16le').decode(heap(this.m).slice(p, p + len - 2))
    })
  }
  withPage<T>(index: number, fn: (page: number) => T): T {
    const page = this.m.FPDF_LoadPage(this.doc, index)
    if (!page) throw new PdfError('FAILED', `${index + 1}. sayfa okunamadı.`)
    if (this.form) this.m.FORM_OnAfterLoadPage(page, this.form)
    try { return fn(page) } finally {
      if (this.form) this.m.FORM_OnBeforeClosePage(page, this.form)
      this.m.FPDF_ClosePage(page)
    }
  }

  // --- okuma

  /** Yazı tipinde adı yazılmamış noktalı "i" varsa yeri. */
  dotted(font: number): Dotted | null { return this.unnamed(font, false)?.dot ?? null }
  /** Yazı tipindeki, adı yazılmamış öteki harfler. */
  drawn(font: number): Drawn | null { return this.unnamed(font, true)?.drawn ?? null }
  private unnamed(font: number, full: boolean): { dot: Dotted | null; drawn?: Drawn | null } | null {
    return this.withMem(4, (n) => {
      if (this.m.FPDFFont_GetIsEmbedded(font) !== 1 || !this.m.FPDFFont_GetFontData(font, 0, 0, n)) return null
      const size = this.view().getUint32(n, true)
      const name = this.withMem(256, (p) => { const k = this.m.FPDFFont_GetBaseFontName(font, p, 256); return new TextDecoder().decode(this.bytes(p, Math.max(0, Math.min(k, 256) - 1))) })
      if (size < 100) return null
      // Tipin numarası sayfa kapanınca başka tipe verilebildiği için adına ve boyuna da bakılır.
      const key = `${font} ${name} ${size}`
      let v = this.dots.get(key)
      if (!v || (full && v.drawn === undefined)) {
        const data = this.withMem(size, (p) => this.m.FPDFFont_GetFontData(font, p, size, n) ? Buffer.from(this.bytes(p, size)) : null)
        const dot = v ? v.dot : data && readDotted(data)
        v = { dot, drawn: full ? data && readDrawn(this, font, data, dot) : undefined }
        this.dots.set(key, v)
      }
      return v
    })
  }

  get pageCount(): number { return this.m.FPDF_GetPageCount(this.doc) }

  info(): DocInfo {
    const pages = this.withMem(8, (p) =>
      Array.from({ length: this.pageCount }, (_, i) => {
        const ok = this.m.FPDF_GetPageSizeByIndexF(this.doc, i, p)
        const v = this.view()
        const width = v.getFloat32(p, true)
        const height = v.getFloat32(p + 4, true)
        return ok && width > 0 && height > 0 ? { width, height } : { width: 595, height: 842 }
      })
    )
    return {
      pages,
      title: this.readUtf16((b, l) => this.m.FPDF_GetMetaText(this.doc, 'Title', b, l)),
      signatures: Math.max(0, this.m.FPDF_GetSignatureCount(this.doc)),
      encrypted: this.m.EPDF_IsEncrypted(this.doc),
      attachments: this.attachments(),
      outline: this.outline(0, 0, { left: 5000 })
    }
  }

  properties(): Properties {
    const meta = (key: string): string => this.readUtf16((b, l) => this.m.FPDF_GetMetaText(this.doc, key, b, l))
    const v = this.withMem(4, (p) => this.m.FPDF_GetFileVersion(this.doc, p) ? this.view().getInt32(p, true) : 0)
    const p = this.m.FPDF_GetDocPermissions(this.doc)
    return {
      title: meta('Title'), author: meta('Author'), subject: meta('Subject'), keywords: meta('Keywords'), creator: meta('Creator'), producer: meta('Producer'),
      created: pdfDate(meta('CreationDate')), modified: pdfDate(meta('ModDate')),
      version: v ? `${Math.floor(v / 10)}.${v % 10}` : '',
      tagged: this.m.FPDFCatalog_IsTagged(this.doc),
      allowed: this.m.EPDF_IsEncrypted(this.doc) ? { print: !!(p & 4), change: !!(p & 8), copy: !!(p & 16), note: !!(p & 32) } : null
    }
  }

  /** `crisp`: ekrandaki okuma görünümü. Yazılar ekranın alt noktalarıyla (LCD) çizilir; taranmış sayfa iki kat noktayla çizilip küçültülür. */
  render(index: number, scale: number, printing = false, crisp = false, bare = false, before?: (page: number) => void): Bitmap {
    return this.withPage(index, (page) => {
      before?.(page)
      const pw = this.m.FPDF_GetPageWidthF(page)
      const ph = this.m.FPDF_GetPageHeightF(page)
      const s = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(pw * ph, 1)))
      const [w, h] = [Math.max(1, Math.round(pw * s)), Math.max(1, Math.round(ph * s))]
      const fold = crisp && s < 2.5 && w * h * 4 <= MAX_PIXELS && this.scanned(page, pw * ph) ? 2 : 1
      const lcd = crisp && fold === 1
      const [width, height] = [w * fold, h * fold]
      const bmp = this.m.FPDFBitmap_Create(width, height, lcd ? 0 : 1)
      if (!bmp) throw new PdfError('FAILED', 'Sayfa görüntüsü için bellek yetersiz.')
      try {
        this.m.FPDFBitmap_FillRect(bmp, 0, 0, width, height, 0xffffffff)
        // `bare`: not ve form kutuları olmadan, yalnızca sayfanın kendisi.
        const flags = (bare ? RENDER_FLAGS & ~1 : RENDER_FLAGS) | (printing ? PRINT_FLAG : 0) | (lcd ? LCD_FLAG : 0)
        this.m.FPDF_RenderPageBitmap(bmp, page, 0, 0, width, height, 0, flags)
        if (this.form && !bare) this.m.FPDF_FFLDraw(this.form, bmp, page, 0, 0, width, height, 0, flags)
        const start = this.m.FPDFBitmap_GetBuffer(bmp)
        const all = heap(this.m)
        if (fold === 2) return { width: w, height: h, data: halve(all.subarray(start, start + width * height * 4), w, h) }
        const data = all.slice(start, start + width * height * 4)
        if (lcd) for (let i = 3; i < data.length; i += 4) data[i] = 255
        return { width, height, data }
      } finally { this.m.FPDFBitmap_Destroy(bmp) }
    })
  }
  /** Sayfanın çoğunu tek bir resim kaplıyor mu? */
  private scanned(page: number, area: number): boolean {
    const n = this.m.FPDFPage_CountObjects(page)
    for (let i = 0; i < Math.min(n, 40); i++) {
      const o = this.m.FPDFPage_GetObject(page, i)
      if (this.m.FPDFPageObj_GetType(o) !== 3) continue
      const [l, b, r, t] = this.withMem(16, (p) => this.m.FPDFPageObj_GetBounds(o, p, p + 4, p + 8, p + 12) ? [0, 4, 8, 12].map((k) => this.view().getFloat32(p + k, true)) : [0, 0, 0, 0])
      if ((r - l) * (t - b) > area * 0.5) return true
    }
    return false
  }

  text(index: number): TextRun[] {
    return this.withText(index, (page, tp) => {
      const runs: TextRun[] = []
      const letters = this.letters(tp)
      let next = 0
      // Bazı programlar bir sözcüğü birkaç parçada yazar; bitişik parçalar tek satır parçası sayılır.
      const pieces: { rect: Rect; l: number; t: number; r: number; b: number }[] = []
      this.eachRect(page, tp, 0, -1, (rect, l, t, r, b) => {
        const p = pieces.at(-1)
        const h = t - b
        if (p && l > p.l && l - p.r < h * 0.12 && l - p.r > -h * 0.6 && Math.min(t, p.t) - Math.max(b, p.b) > 0.7 * Math.max(h, p.t - p.b)) {
          const [x, y] = [Math.min(p.rect.x, rect.x), Math.min(p.rect.y, rect.y)]
          p.rect = { x, y, w: Math.max(p.rect.x + p.rect.w, rect.x + rect.w) - x, h: Math.max(p.rect.y + p.rect.h, rect.y + rect.h) - y }
          p.r = Math.max(p.r, r); p.t = Math.max(p.t, t); p.b = Math.min(p.b, b)
        } else pieces.push({ rect, l, t, r, b })
      })
      for (const { rect, l, t, r, b } of pieces) {
        // Satırlar sayfadaki harf sırasıyla gelir; her satır kendi harflerini kaldığı yerden toplar.
        const own: Letter[] = []
        const within = (c: Letter): boolean => { const x = (c.l + c.r) / 2; const y = (c.b + c.t) / 2; return x >= l - 0.5 && x <= r + 0.5 && y >= b - c.t + c.b && y <= t + c.t - c.b }
        let from = next
        while (from < letters.length && from < next + 50 && !within(letters[from])) from++
        while (from < letters.length && within(letters[from])) own.push(letters[from++])
        if (own.length) next = from
        const n = this.m.FPDFText_GetBoundedText(tp, l, t, r, b, 0, 0)
        if (n <= 0) continue
        const text = mend(this.withMem((n + 1) * 2, (p) => {
          const got = this.m.FPDFText_GetBoundedText(tp, l, t, r, b, p, n + 1)
          return new TextDecoder('utf-16le').decode(heap(this.m).slice(p, p + got * 2))
        }).replace(/[\0\r\n]+/g, ' '), own)
        if (text.trim()) runs.push({ ...rect, text, edges: this.m.FPDFPage_GetRotation(page) ? undefined : edges(text, own.map((c) => c.fix ? { ...c, code: 0x69 } : c), l, r) })
      }
      return runs
    })
  }

  private letters(tp: number): Letter[] {
    return this.withMem(16, (p) => {
      const out: Letter[] = []
      let gap = true
      const fix = mended(this, tp)
      const count = this.m.FPDFText_CountChars(tp)
      for (let i = 0; i < count; i++) {
        const code = this.m.FPDFText_GetUnicode(tp, i)
        if (code <= 32) { gap = true; continue }
        if (!this.m.FPDFText_GetLooseCharBox(tp, i, p)) continue
        const [l, t, r, b] = [0, 4, 8, 12].map((o) => this.view().getFloat32(p + o, true))
        out.push({ code, fix: fix.has(i), l, r, t: Math.max(t, b), b: Math.min(t, b), gap })
        gap = false
      }
      return out
    })
  }

  /** Sayfanın harfleri, PDFium'un sayı sırasıyla; her harf dizide tek birim tutar. */
  pageText(index: number): string {
    return this.withText(index, (_, tp) => this.chars(tp))
  }
  private chars(tp: number): string {
    let s = ''
    const fix = mended(this, tp)
    for (let i = 0, n = this.m.FPDFText_CountChars(tp); i < n; i++) { const c = fix.has(i) ? 0x69 : this.m.FPDFText_GetUnicode(tp, i); s += c > 0 && c <= 0xffff ? String.fromCharCode(c) : ' ' }
    return s
  }

  /** `from` ve `count` sayfa aralığıdır; uzun belge parça parça aranır ki arada çizim yapılabilsin. */
  search(query: string, o?: FindOptions, max = MAX_HITS, from = 0, count = Infinity): SearchHit[] {
    const end = Math.min(this.pageCount, from + count)
    const hits: SearchHit[] = []
    if (!query.trim()) return hits
    const own = (page: number, tp: number, i: number, opts: FindOptions): void => {
      for (const found of findAll(this.chars(tp), query, opts, max - hits.length)) {
        const rects: Rect[] = []
        for (const [a, b] of found) this.eachRect(page, tp, a, b - a, (r) => { rects.push(r) })
        hits.push({ page: i, rects })
      }
    }
    if (o) {
      for (let i = from; i < end && hits.length < max; i++) {
        try { this.withText(i, (page, tp) => own(page, tp, i, o)) } catch (e) { if (!(e instanceof PdfError)) throw e }
      }
      return hits
    }
    for (let i = from; i < end && hits.length < max; i++) {
      try {
        this.withText(i, (page, tp) => mended(this, tp).size ? own(page, tp, i, { ...FIND, accents: true }) : this.withUtf16(query, (q) => {
          const find = this.m.FPDFText_FindStart(tp, q, 0, 0)
          try {
            while (hits.length < max && this.m.FPDFText_FindNext(find)) {
              const rects: Rect[] = []
              this.eachRect(page, tp, this.m.FPDFText_GetSchResultIndex(find), this.m.FPDFText_GetSchCount(find),
                (r) => { rects.push(r) })
              hits.push({ page: i, rects })
            }
          } finally { this.m.FPDFText_FindClose(find) }
        }))
      } catch (e) {
        // Tek bir hasarlı sayfa aramanın geri kalanını durdurmamalı.
        if (!(e instanceof PdfError)) throw e
      }
    }
    return hits
  }

  withText<T>(index: number, fn: (page: number, textPage: number) => T): T {
    return this.withPage(index, (page) => {
      const tp = this.m.FPDFText_LoadPage(page)
      if (!tp) throw new PdfError('FAILED', 'Sayfanın metni okunamadı.')
      try { return fn(page, tp) } finally { this.m.FPDFText_ClosePage(tp) }
    })
  }

  toSeen(page: number, l: number, t: number, r: number, b: number): Rect {
    const K = 20
    const w = Math.round(this.m.FPDF_GetPageWidthF(page) * K)
    const h = Math.round(this.m.FPDF_GetPageHeightF(page) * K)
    const at = (x: number, y: number): [number, number] => this.withMem(8, (p) => { this.m.FPDF_PageToDevice(page, 0, 0, w, h, 0, x, y, p, p + 4); return [this.view().getInt32(p, true) / K, this.view().getInt32(p + 4, true) / K] })
    const [x1, y1] = at(l, t)
    const [x2, y2] = at(r, b)
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
  }
  annotRect(page: number, a: number): Rect | null {
    const v = this.withMem(16, (p) => this.m.FPDFAnnot_GetRect(a, p) ? [0, 4, 8, 12].map((o) => this.view().getFloat32(p + o, true)) : null)
    return v && this.toSeen(page, v[0], v[1], v[2], v[3])
  }
  /** Görünen her harf ve yeri; boşluklar yoktur. */
  charBoxes(index: number): (Rect & { c: string; gap: boolean })[] {
    return this.withText(index, (page, tp) => this.letters(tp).map((l) => ({ ...this.toSeen(page, l.l, l.t, l.r, l.b), c: String.fromCodePoint(l.code), gap: l.gap })))
  }
  /** Sayfanın okuma sırasındaki metni. */
  reading(index: number): ReadBlock[] {
    return layout(this, index, false).blocks.flatMap((b): ReadBlock[] => {
      const rect = { x: b.x, y: b.y, w: b.w, h: b.h }
      return b.kind === 'para' ? [{ rect, text: textOf(b).trim(), level: b.level }] : b.kind === 'table' ? [{ rect, level: 0, rows: b.rows, text: b.rows.map((r) => r.filter(Boolean).join(', ')).join('. ') }] : []
    })
  }
  editPage(index: number): EditPage { return editPage(this, index) }
  lineAt(index: number, x: number, y: number): TextLine | null { return lineAt(this, index, x, y) }
  links(index: number): PageLink[] { return links(this, index) }
  webLinks(from: number, count: number): { page: number; rect: Rect; uri: string }[] {
    const out: { page: number; rect: Rect; uri: string }[] = []
    for (let i = from; i < Math.min(from + count, this.pageCount); i++) out.push(...webLinks(this, i).map((l) => ({ ...l, page: i })))
    return out
  }

  /** Metin dikdörtgenlerini sol üst köşe kökenli, döndürme uygulanmış nokta birimine çevirir. */
  private eachRect(page: number, tp: number, start: number, count: number,
    fn: (r: Rect, l: number, t: number, right: number, b: number) => void): void {
    const K = 20
    const w = Math.round(this.m.FPDF_GetPageWidthF(page) * K)
    const h = Math.round(this.m.FPDF_GetPageHeightF(page) * K)
    const n = this.m.FPDFText_CountRects(tp, start, count)
    this.withMem(40, (p) => {
      const toDevice = (x: number, y: number): [number, number] => {
        this.m.FPDF_PageToDevice(page, 0, 0, w, h, 0, x, y, p + 32, p + 36)
        const v = this.view()
        return [v.getInt32(p + 32, true) / K, v.getInt32(p + 36, true) / K]
      }
      for (let i = 0; i < n; i++) {
        if (!this.m.FPDFText_GetRect(tp, i, p, p + 8, p + 16, p + 24)) continue
        const v = this.view()
        const [l, t, r, b] = [0, 8, 16, 24].map((o) => v.getFloat64(p + o, true))
        const [x1, y1] = toDevice(l, t)
        const [x2, y2] = toDevice(r, b)
        fn({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }, l, t, r, b)
      }
    })
  }

  private outline(parent: number, depth: number, budget: { left: number }): OutlineItem[] {
    const items: OutlineItem[] = []
    if (depth > 12) return items
    // Bütçe, kendine dönen (hasarlı) yer imi zincirlerini de sonlandırır.
    for (let b = this.m.FPDFBookmark_GetFirstChild(this.doc, parent); b && budget.left-- > 0;
      b = this.m.FPDFBookmark_GetNextSibling(this.doc, b)) {
      const dest = this.m.FPDFBookmark_GetDest(this.doc, b)
      const page = dest ? this.m.FPDFDest_GetDestPageIndex(this.doc, dest) : -1
      const cur = b
      items.push({
        title: this.readUtf16((buf, len) => this.m.FPDFBookmark_GetTitle(cur, buf, len)) || 'Adsız',
        page: page >= 0 ? page : null,
        children: this.outline(b, depth + 1, budget)
      })
    }
    return items
  }

  // --- ekler. Anahtar: "d:<sıra>" belge eki, "p:<sayfa>:<sıra>" sayfaya iliştirilmiş ek.

  private attachments(): Attachment[] {
    const list: Attachment[] = []
    const n = this.m.FPDFDoc_GetAttachmentCount(this.doc)
    for (let i = 0; i < n; i++) {
      const a = this.m.FPDFDoc_GetAttachment(this.doc, i)
      if (a) list.push(this.describe(a, `d:${i}`, null))
    }
    return list
  }

  /** Sayfaları tek tek yüklediği için pahalıdır; büyük belgelerde parça parça çağrılır. */
  pageAttachments(from: number, count: number): Attachment[] {
    const list: Attachment[] = []
    for (let i = from; i < Math.min(from + count, this.pageCount); i++) {
      const page = this.m.FPDF_LoadPage(this.doc, i)
      if (!page) continue
      try {
        const count = this.m.FPDFPage_GetAnnotCount(page)
        for (let j = 0; j < count; j++) {
          const annot = this.m.FPDFPage_GetAnnot(page, j)
          if (!annot) continue
          try {
            if (this.m.FPDFAnnot_GetSubtype(annot) !== ANNOT_FILE_ATTACHMENT) continue
            const a = this.m.FPDFAnnot_GetFileAttachment(annot)
            if (a) list.push(this.describe(a, `p:${i}:${j}`, i))
          } finally { this.m.FPDFPage_CloseAnnot(annot) }
        }
      } finally { this.m.FPDF_ClosePage(page) }
    }
    return list
  }

  setFile(a: number, bytes: Uint8Array): boolean {
    return this.withMem(Math.max(1, bytes.length), (p) => {
      heap(this.m).set(bytes, p)
      return this.m.FPDFAttachment_SetFile(a, this.doc, p, bytes.length)
    })
  }

  private describe(a: number, key: string, page: number | null): Attachment {
    const size = this.withMem(4, (p) => {
      this.view().setUint32(p, 0, true)
      this.m.FPDFAttachment_GetFile(a, 0, 0, p)
      return this.view().getUint32(p, true)
    })
    const name = this.readUtf16((b, l) => this.m.FPDFAttachment_GetName(a, b, l)) || 'Adsız ek'
    return { key, name, size, page }
  }

  attachment(key: string): Uint8Array {
    const [kind, a, b] = key.split(':')
    if (kind === 'd') return this.attachmentBytes(this.m.FPDFDoc_GetAttachment(this.doc, Number(a)))
    return this.withPage(Number(a), (page) => {
      const annot = this.m.FPDFPage_GetAnnot(page, Number(b))
      if (!annot) throw new PdfError('FAILED', 'Ek bulunamadı.')
      try { return this.attachmentBytes(this.m.FPDFAnnot_GetFileAttachment(annot)) }
      finally { this.m.FPDFPage_CloseAnnot(annot) }
    })
  }

  private attachmentBytes(a: number): Uint8Array {
    if (!a) throw new PdfError('FAILED', 'Ek bulunamadı.')
    return this.withMem(4, (lenPtr) => {
      this.view().setUint32(lenPtr, 0, true)
      this.m.FPDFAttachment_GetFile(a, 0, 0, lenPtr)
      const size = this.view().getUint32(lenPtr, true)
      if (!size) return new Uint8Array()
      return this.withMem(size, (p) => {
        if (!this.m.FPDFAttachment_GetFile(a, p, size, lenPtr)) throw new PdfError('FAILED', 'Ek okunamadı.')
        return heap(this.m).slice(p, p + size)
      })
    })
  }

  signatures(): RawSignature[] {
    const bytes = (call: (p: number, n: number) => number): Uint8Array => {
      const n = call(0, 0)
      return n > 0 ? this.withMem(n, (p) => { call(p, n); return heap(this.m).slice(p, p + n) }) : new Uint8Array()
    }
    const ascii = (b: Uint8Array): string => Buffer.from(b).toString('latin1').replace(/\0+$/, '')
    return Array.from({ length: Math.max(0, this.m.FPDF_GetSignatureCount(this.doc)) }, (_, i) => {
      const s = this.m.FPDF_GetSignatureObject(this.doc, i)
      const n = this.m.FPDFSignatureObj_GetByteRange(s, 0, 0)
      return {
        byteRange: n > 0 ? this.withMem(n * 4, (p) => {
          this.m.FPDFSignatureObj_GetByteRange(s, p, n)
          return Array.from({ length: n }, (_, k) => this.view().getInt32(p + k * 4, true))
        }) : [],
        contents: bytes((p, l) => this.m.FPDFSignatureObj_GetContents(s, p, l)),
        subFilter: ascii(bytes((p, l) => this.m.FPDFSignatureObj_GetSubFilter(s, p, l))),
        reason: this.readUtf16((p, l) => this.m.FPDFSignatureObj_GetReason(s, p, l)),
        time: ascii(bytes((p, l) => this.m.FPDFSignatureObj_GetTime(s, p, l))),
        docMdp: this.m.FPDFSignatureObj_GetDocMDPPermission(s)
      }
    }).filter((s) => s.byteRange.length || s.contents.length) // imzalanmayı bekleyen boş kutular sayılmaz
  }

  fieldDetails(): Promise<FieldDetails> { return this.details ??= readDetails(this.save(false), this.password) }

  async marks(index: number): Promise<PageMarks> {
    const found = marks(this, index)
    // Sınır, alanın sayfadaki parçasında değil üst kaydında duruyorsa PDFium onu veremez; o zaman dosyadan okunur.
    const missing = found.fields.filter((f) => f.kind === 'text' && f.maxLength === null)
    if (missing.length) {
      const { limits } = await this.fieldDetails()
      for (const f of missing) f.maxLength = limits.get(f.name) ?? null
    }
    return found
  }

  notes(from: number, count: number): NoteItem[] {
    const list: NoteItem[] = []
    for (let page = from; page < Math.min(from + count, this.pageCount); page++) for (const n of marks(this, page).notes) list.push({ ...n, page })
    return list
  }

  // --- düzenleme

  edit(e: Edit): void | Promise<void> {
    const n = this.pageCount
    const valid = (i: number): boolean => Number.isInteger(i) && i >= 0 && i < n
    switch (e.type) {
      case 'notes': return addNotes(this, e.notes, e.author)
      case 'reply': return reply(this, e)
      case 'dress': return dress(this)
      case 'formData': return fillForm(this, e.values).then(() => recalculate(this))
      case 'noteText': return setNoteText(this, e.page, e.index, e.text)
      case 'noteMove': return moveNote(this, e.page, e.index, e.x, e.y)
      case 'noteDelete': return removeNote(this, e.page, e.index)
      case 'erase': return erase(this, e)
      case 'attachNote': return attachNote(this, e)
      case 'field': return setField(this, e.page, e.index, e.value).then(() => recalculate(this))
      case 'rotate':
        if (!e.pages.every(valid)) throw new PdfError('FAILED', 'Sayfa bulunamadı.')
        for (const i of e.pages) this.withPage(i, (p) =>
          this.m.FPDFPage_SetRotation(p, (this.m.FPDFPage_GetRotation(p) + (e.by === 90 ? 1 : 3)) % 4))
        return
      case 'delete': {
        const pages = [...new Set(e.pages)].sort((a, b) => b - a)
        if (!pages.length || !pages.every(valid)) throw new PdfError('FAILED', 'Sayfa bulunamadı.')
        if (pages.length >= n) throw new PdfError('FAILED', 'Belgede en az bir sayfa kalmalı.')
        for (const i of pages) this.m.FPDFPage_Delete(this.doc, i)
        return
      }
      case 'move':
        if (!valid(e.from) || !valid(e.to)) throw new PdfError('FAILED', 'Sayfa bulunamadı.')
        this.withMem(4, (p) => {
          this.view().setInt32(p, e.from, true)
          if (!this.m.FPDF_MovePages(this.doc, p, 1, e.to)) throw new PdfError('FAILED', 'Sayfa taşınamadı.')
        })
        return
      case 'stamp':
        if (!valid(e.page)) throw new PdfError('FAILED', 'Sayfa bulunamadı.')
        this.withPage(e.page, (page) => this.stamp(page, e.rect, e.image))
        return
      case 'insert': {
        const other = PdfDocument.open(this.m, e.bytes)
        try {
          const at = Math.min(Math.max(0, e.at), n)
          if (!this.m.FPDF_ImportPagesByIndex(this.doc, other.doc, 0, 0, at)) throw new PdfError('FAILED', 'Sayfalar eklenemedi.')
        } finally { other.close() }
        return
      }
      case 'attach': {
        const a = this.withUtf16(e.name, (p) => this.m.FPDFDoc_AddAttachment(this.doc, p))
        if (!a) throw new PdfError('FAILED', 'Bu adla bir ek zaten var.')
        if (!this.setFile(a, e.bytes)) throw new PdfError('FAILED', 'Dosya eklenemedi.')
        return
      }
      case 'detach': {
        const [kind, i] = e.key.split(':')
        if (kind !== 'd' || !this.m.FPDFDoc_DeleteAttachment(this.doc, Number(i)))
          throw new PdfError('FAILED', 'Ek silinemedi.')
        return
      }
      case 'many': return (async () => { for (const x of e.edits) await this.edit(x) })()
      default: return contentEdit(this, e)
    }
  }

  /** PNG'yi, ekranda görünen dikdörtgene sayfa içeriği olarak yerleştirir. */
  private stamp(page: number, r: Rect, png: Uint8Array): void {
    const obj = this.m.FPDFPageObj_NewImageObj(this.doc)
    const loaded = this.withMem(png.length, (p) => {
      heap(this.m).set(png, p)
      return this.m.EPDFImageObj_SetPng(page, 0, obj, p, png.length)
    })
    if (!loaded) throw new PdfError('FAILED', 'İmza görüntüsü eklenemedi.')
    const K = 100
    const w = Math.round(this.m.FPDF_GetPageWidthF(page) * K)
    const h = Math.round(this.m.FPDF_GetPageHeightF(page) * K)
    this.withMem(16, (p) => {
      const at = (x: number, y: number): [number, number] => {
        this.m.FPDF_DeviceToPage(page, 0, 0, w, h, 0, Math.round(x * K), Math.round(y * K), p, p + 8)
        return [this.view().getFloat64(p, true), this.view().getFloat64(p + 8, true)]
      }
      // Görüntünün sol altı, sağ altı ve sol üstü; döndürülmüş sayfada da imza düz durur.
      const [ox, oy] = at(r.x, r.y + r.h)
      const [ax, ay] = at(r.x + r.w, r.y + r.h)
      const [bx, by] = at(r.x, r.y)
      this.m.FPDFImageObj_SetMatrix(obj, ax - ox, ay - oy, bx - ox, by - oy, ox, oy)
    })
    this.m.FPDFPage_InsertObject(page, obj)
    if (!this.m.FPDFPage_GenerateContent(page)) throw new PdfError('FAILED', 'İmza görüntüsü eklenemedi.')
  }

  isOwner(): boolean { return this.m.EPDF_IsOwnerUnlocked(this.doc) }
  /** Parolayı ve izinleri kayıt sırasında uygulanacak şekilde ayarlar; boş `owner` korumayı kaldırır. */
  protect(user: string, owner: string, allowed: number): Uint8Array {
    if (!owner) { if (this.m.EPDF_IsEncrypted(this.doc) && !this.m.EPDF_RemoveEncryption(this.doc)) throw new PdfError('FAILED', 'Parola kaldırılamadı.') }
    else if (!this.m.EPDF_SetEncryption(this.doc, user, owner, allowed)) throw new PdfError('FAILED', 'Parola konulamadı.')
    return this.save(false)
  }

  /** Artımlı kayıt özgün baytlara dokunmaz (imzalar korunur); tam kayıt silinen içeriği dosyadan atar. */
  save(incremental: boolean): Uint8Array {
    // Kaydın kendisi de dosyayı baştan sona okur; onlar bellekte kalmaz.
    const { read } = this.file.source
    try { return PdfDocument.saved(this.m, this.doc, incremental) } finally { this.file.source.read = read }
  }
  /** Artımlı kaydın yalnızca özgün baytlardan sonrası; özgün baytlar olduğu gibi yazılmadıysa null. */
  saveTail(): Uint8Array | null {
    const { read } = this.file.source
    try { return collect(this.m, (w) => !!this.m.FPDF_SaveAsCopy(this.doc, w, SAVE_INCREMENTAL), this.source) } finally { this.file.source.read = read }
  }
  static saved(m: WrappedPdfiumModule, doc: number, incremental = false): Uint8Array {
    const out = collect(m, (w) => !!m.FPDF_SaveAsCopy(doc, w, incremental ? SAVE_INCREMENTAL : SAVE_FULL))
    if (!out) throw new PdfError('FAILED', 'PDF oluşturulamadı.')
    return out
  }
}
