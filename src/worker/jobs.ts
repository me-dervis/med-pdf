/** Belge süreçlerinin dışında yapılan uzun işler. Her iş ayrı bir süreçte çalışır; baytla başlar, baytla biter. */
import { PDFArray, PDFDict, EncryptedPDFError, PDFDocument, PDFName, PDFRef } from '@cantoo/pdf-lib'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { PdfDocument, PdfError } from '../engine/pdf-document'
import type { Edit } from '../shared/types'
import { fold, newDocument } from '../engine/appearance'
import { exportImages, exportText, extractImages } from './export'
import { exportForm, exportNotes, formValues, importNotes, readForm } from './fdf'
import { blankPages, booklet, dropImages, dropNotes, dropSignatures, fullInfo, headline, layerFrom, onePage, repair, resize, splitPhotos, unlockForm, wash } from './extra'
import { compare } from './compare'
import { addDest, dests, media, scripts, xfa } from './hidden-content'
import { preflight, toPdfA } from './standards'
import { drawing, setLayers } from './drawing'
import { addField, removeField } from './forms'
import { searchFolder } from './folder-search'
import { textless } from './ocr'
import { commonFont, scannedPages } from './scan-edit'
import { scanCut, scanDraw, scanLift, scanOcr, scanOpen } from './scan-session'
import { embed, overlay } from './overlay'

export type Progress = (text: string, percent: number) => void
export interface Env { m: WrappedPdfiumModule; progress: Progress }
export interface Source { name: string; bytes: Uint8Array; password?: string }
type Job = (env: Env, ...args: never[]) => unknown

export async function using<T>(m: WrappedPdfiumModule, bytes: Uint8Array, password: string, fn: (d: PdfDocument) => T | Promise<T>): Promise<T> {
  const d = PdfDocument.open(m, bytes, password)
  try { return await fn(d) } finally { d.close() }
}
const isPdf = (b: Uint8Array): boolean => Buffer.from(b.buffer, b.byteOffset, Math.min(b.length, 1024)).includes('%PDF-')
const fresh = (m: WrappedPdfiumModule): Promise<Uint8Array> => using(m, EMPTY, '', (d) => d.save(false))
/** Tek boş sayfalı belge; ilk sayfası iş bitince silinir. */
const EMPTY = Buffer.from('%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')
const A4 = { w: 595.28, h: 841.89 }

export async function imagesToPdf(_: Env, images: Uint8Array[], size: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (const b of images) {
    const img = await embed(doc, b)
    if (size === 'a4') {
      const [w, h] = img.width > img.height ? [A4.h, A4.w] : [A4.w, A4.h]
      const s = Math.min((w - 56) / img.width, (h - 56) / img.height)
      doc.addPage([w, h]).drawImage(img, { x: (w - img.width * s) / 2, y: (h - img.height * s) / 2, width: img.width * s, height: img.height * s })
    } else {
      // 150 dpi sayılır; çok küçük ya da çok büyük resim kullanışlı bir sayfaya oturtulur.
      const s = Math.min(1500 / Math.max(img.width, img.height), Math.max(0.48, 200 / Math.max(img.width, img.height)))
      doc.addPage([img.width * s, img.height * s]).drawImage(img, { x: 0, y: 0, width: img.width * s, height: img.height * s })
    }
  }
  return doc.save()
}

/** Düz yazıyı A4 sayfalara dizer. */
export async function textToPdf(_: Env, text: string): Promise<Uint8Array> {
  const { doc, font, chars } = await newDocument(false)
  const t = [...text.normalize('NFC').replace(/\t/g, '    ')].map((c) => c === '\n' || chars.has(c.codePointAt(0)!) ? c : '?').join('')
  const lines = fold(t, font, 11, A4.w - 112)
  for (let i = 0; i < Math.max(1, lines.length); i += 52) {
    const page = doc.addPage([A4.w, A4.h])
    lines.slice(i, i + 52).forEach((l, k) => { if (l) page.drawText(l, { x: 56, y: A4.h - 66 - k * 14, size: 11, font }) })
  }
  return doc.save()
}

/**
 * Sayfa başka belgeye alınırken PDFium, üst alana bağlı form kutularını boş bırakıyor ya da çöküyor. Üst alandan gelen
 * değerler kutunun kendisine yazılıp bağ koparılır; görünüm, notlar ve bağlantılar olduğu gibi kalır.
 */
export async function loosen(_: Env, bytes: Uint8Array, password = ''): Promise<Uint8Array> {
  let doc: PDFDocument
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false, password }) } catch { return bytes }
  const n = PDFName.of
  let found = false
  for (const p of doc.getPages()) for (const r of p.node.Annots()?.asArray() ?? []) {
    const w = doc.context.lookup(r)
    if (!(w instanceof PDFDict) || w.lookup(n('Subtype')) !== n('Widget') || !w.has(n('Parent'))) continue
    for (let up = w.lookup(n('Parent')), k = 0; up instanceof PDFDict && k < 20; up = up.lookup(n('Parent')), k++)
      for (const [key, v] of up.entries()) if (key !== n('Kids') && key !== n('Parent') && !w.has(key)) w.set(key, v)
    w.delete(n('Parent'))
    found = true
  }
  return found ? doc.save({ useObjectStreams: false, updateFieldAppearances: false }) : bytes
}

export async function merge(env: Env, files: Source[], marks: boolean): Promise<Uint8Array> {
  const { m, progress } = env
  return using(m, await fresh(m), '', async (d) => {
    const items: { title: string; page: number }[] = []
    for (const [i, f] of files.entries()) {
      progress(f.name, (100 * i) / files.length)
      const at = d.pageCount
      const bytes = isPdf(f.bytes) ? await loosen(env, f.bytes) : await imagesToPdf(env, [f.bytes], 'fit')
      try { await d.edit({ type: 'insert', bytes, at }) }
      catch (e) { throw new Error(e instanceof PdfError && e.code === 'PASSWORD' ? `${f.name} parolalı. Önce parolasını kaldır.` : `${f.name}: ${(e as Error).message}`) }
      items.push({ title: f.name.replace(/\.[^.]+$/, ''), page: at - 1 })
    }
    await d.edit({ type: 'delete', pages: [0] })
    if (marks) await d.edit({ type: 'bookmark', op: 'add', items })
    return d.save(false)
  })
}

/** Açık belgenin seçilen sayfalarından yeni belge. */
export const cut = async (env: Env, src: PdfDocument, pages: number[]): Promise<Uint8Array> => using(env.m, await fresh(env.m), '', (d) => {
  d.withMem(pages.length * 4, (p) => {
    pages.forEach((n, k) => d.view().setInt32(p + k * 4, n, true))
    if (!d.m.FPDF_ImportPagesByIndex(d.doc, src.doc, p, pages.length, 1)) throw new PdfError('FAILED', 'Sayfalar ayrılamadı.')
  })
  d.m.FPDFPage_Delete(d.doc, 0)
  return d.save(false)
})
export async function split(env: Env, bytes: Uint8Array, password: string, parts: number[][]): Promise<Uint8Array[]> {
  bytes = await loosen(env, bytes, password)
  return using(env.m, bytes, password, async (src) => {
    const out: Uint8Array[] = []
    for (const [i, pages] of parts.entries()) {
      env.progress(`${i + 1}. parça`, (100 * i) / parts.length)
      out.push(await cut(env, src, pages))
    }
    return out
  })
}

/** Dosya boyutuna göre bölme: her parça, sınırı aşmayan en uzun sayfa dizisidir. */
export async function splitBySize(env: Env, bytes: Uint8Array, password: string, limit: number): Promise<Uint8Array[]> {
  bytes = await loosen(env, bytes, password)
  const count = await using(env.m, bytes, password, (d) => d.pageCount)
  const out: Uint8Array[] = []
  for (let from = 0; from < count;) {
    env.progress(`${from + 1}. sayfa`, (100 * from) / count)
    const take = async (n: number): Promise<Uint8Array> => (await split({ ...env, progress: () => undefined }, bytes, password, [Array.from({ length: n }, (_, i) => from + i)]))[0]
    let [good, best, bad] = [1, await take(1), count - from + 1]
    while (bad - good > 1) {
      const n = Math.min(good * 2, Math.floor((good + bad) / 2))
      const b = await take(n)
      if (b.length <= limit) { good = n; best = b } else bad = n
    }
    out.push(best)
    from += good
  }
  return out
}

export function nup(env: Env, bytes: Uint8Array, password: string, across: number, down: number): Promise<Uint8Array> {
  return using(env.m, bytes, password, (d) => {
    const { width, height } = d.info().pages[0]
    const wide = across * width > down * height
    const next = d.m.FPDF_ImportNPagesToOne(d.doc, wide ? A4.h : A4.w, wide ? A4.w : A4.h, across, down)
    if (!next) throw new PdfError('FAILED', 'Sayfalar yerleştirilemedi.')
    try { return PdfDocument.saved(d.m, next) } finally { d.m.FPDF_CloseDocument(next) }
  })
}

/** Belgeyi pdf-lib ile açar; imkân yoksa önce PDFium'a düzelttirir. */
export async function load(m: WrappedPdfiumModule, bytes: Uint8Array): Promise<PDFDocument> {
  try { return await PDFDocument.load(bytes, { updateMetadata: false }) }
  catch (e) {
    if (e instanceof EncryptedPDFError) throw new Error('Bu belge korumalı. Önce “Parolayı kaldır” aracını kullan.')
    return PDFDocument.load(await using(m, bytes, '', (d) => d.save(false)), { updateMetadata: false })
  }
}
/** pdf-lib'in bıraktığı sahipsiz nesneler dosyada kalmasın diye PDFium ile yeniden yazılır. */
export const finish = async (m: WrappedPdfiumModule, doc: PDFDocument): Promise<Uint8Array> => using(m, await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), '', (d) => d.save(false))

/** Belgedeki bütün sözlükleri, her birini bir kez gezer. */
export function eachDict(doc: PDFDocument, fn: (d: PDFDict) => void): void {
  const walk = (o: unknown): void => {
    if (o instanceof PDFDict) { fn(o); for (const [, v] of o.entries()) if (!(v instanceof PDFRef)) walk(v) }
    else if (o instanceof PDFArray) o.asArray().forEach((v) => { if (!(v instanceof PDFRef)) walk(v) })
    else if (o && typeof o === 'object' && 'dict' in o) walk(o.dict)
  }
  for (const [, o] of doc.context.enumerateIndirectObjects()) walk(o)
}
export interface Sanitize { meta: boolean; scripts: boolean; files: boolean; notes: boolean; links: boolean; forms: boolean }
export async function sanitize({ m }: Env, bytes: Uint8Array, o: Sanitize): Promise<Uint8Array> {
  if (o.forms) bytes = await using(m, bytes, '', async (d) => { await d.edit({ type: 'flatten', pages: Array.from({ length: d.pageCount }, (_, i) => i) }); return d.save(false) })
  const doc = await load(m, bytes)
  const n = PDFName.of
  const names = doc.catalog.lookupMaybe(n('Names'), PDFDict)
  if (o.meta) { eachDict(doc, (d) => { d.delete(n('Metadata')); d.delete(n('PieceInfo')); d.delete(n('LastModified')) }); doc.context.trailerInfo.Info = undefined }
  if (o.scripts) {
    names?.delete(n('JavaScript'))
    const risky = new Set(['JavaScript', 'Launch', 'SubmitForm', 'ImportData'])
    const bad = (a: unknown): boolean => { const d = a instanceof PDFRef ? doc.context.lookup(a) : a; return d instanceof PDFDict && risky.has(String(d.lookup(n('S')) ?? '').slice(1)) }
    if (doc.catalog.get(n('OpenAction')) && !(doc.catalog.lookup(n('OpenAction')) instanceof PDFArray)) doc.catalog.delete(n('OpenAction'))
    eachDict(doc, (d) => { d.delete(n('AA')); for (const k of ['A', 'Next']) if (bad(d.get(n(k)))) d.delete(n(k)) })
  }
  if (o.files) { names?.delete(n('EmbeddedFiles')); doc.catalog.delete(n('Collection')); doc.catalog.delete(n('AF')) }
  const drop = new Set([...(o.links ? ['Link'] : []), ...(o.files ? ['FileAttachment'] : []), ...(o.forms ? ['Widget'] : []),
    ...(o.notes ? ['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Popup', 'Redact', 'Sound'] : [])])
  for (const p of doc.getPages()) {
    const list = p.node.Annots()
    for (let i = (list?.size() ?? 0) - 1; i >= 0; i--) {
      const a = list!.lookup(i)
      if (a instanceof PDFDict && drop.has(String(a.lookup(n('Subtype')) ?? '').slice(1))) list!.remove(i)
    }
  }
  if (o.forms) doc.catalog.delete(n('AcroForm'))
  return finish(m, doc)
}

/** Belgeye sırayla değişiklik uygular; toplu işlemde kullanılır. */
export const edits = (env: Env, bytes: Uint8Array, password: string, list: Edit[]): Promise<Uint8Array> => using(env.m, bytes, password, async (d) => { for (const e of list) await d.edit(e); return d.save(false) })
export const info = (env: Env, bytes: Uint8Array, password: string): unknown => using(env.m, bytes, password, (d) => d.info())

export const JOBS: Record<string, Job> = {
  overlay: (_: Env, ...a: Parameters<typeof overlay>) => overlay(...a),
  imagesToPdf, textToPdf, merge, split, splitBySize, nup, sanitize, edits, info, exportText, exportImages, extractImages, textless, scannedPages, commonFont: (_: Env, pages: Parameters<typeof commonFont>[0]) => commonFont(pages), scanOpen, scanCut, scanOcr, scanLift, scanDraw,
  exportNotes, importNotes, exportForm, readForm, formValues, searchFolder, addField, removeField, drawing, setLayers, compare, preflight, toPdfA, media, scripts, xfa, dests, addDest,
  loosen, resize, onePage, booklet, layerFrom, wash, blankPages, dropSignatures, dropImages, dropNotes, unlockForm, repair, headline, splitPhotos, fullInfo
} as Record<string, Job>
