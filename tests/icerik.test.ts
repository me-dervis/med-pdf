import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PDFDocument, rgb } from '@cantoo/pdf-lib'
import jpeg from 'jpeg-js'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { parsePages, TOOLS } from '../src/shared/tools'
import type { Edit } from '../src/shared/types'
import { imagesToPdf, merge, nup, sanitize, split, splitBySize, textToPdf, type Env } from '../src/worker/jobs'
import { overlay } from '../src/worker/overlay'
import { makePdf, PNG } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
const open = (b: Uint8Array, pw = ''): PdfDocument => PdfDocument.open(env.m, b, pw)
const words = (d: PdfDocument, i = 0): string => d.text(i).map((t) => t.text).join(' ').trim()
/** Düzenler, kaydeder ve sonucu yeniden açar. */
async function after(b: Uint8Array, ...edits: Edit[]): Promise<PdfDocument> {
  const d = open(b)
  for (const e of edits) await d.edit(e)
  const out = d.save(false)
  d.close()
  return open(out)
}
const dark = (d: PdfDocument, page: number, x: number, y: number): number[] => { const b = d.render(page, 1); const o = (Math.round(y) * b.width + Math.round(x)) * 4; return [...b.data.slice(o, o + 3)] }

test('sayfa aralığı', () => {
  expect(parsePages('', 3)).toEqual([0, 1, 2])
  expect(parsePages('3, 1-2,8-', 9)).toEqual([0, 1, 2, 7, 8])
  for (const bad of ['0', '4', '2-1', 'a', '1-99']) expect(() => parsePages(bad, 3)).toThrow(/anlaşılamadı/)
  expect(new Set(TOOLS.map((t) => t.id)).size).toBe(TOOLS.length)
})

test('boş sayfa, kırpma ve kırpmayı kaldırma', async () => {
  const d = await after(await makePdf(), { type: 'blank', at: 1, w: 300, h: 400 }, { type: 'crop', pages: [0], rect: { x: 50, y: 60, w: 200, h: 100 } })
  expect(d.info().pages.slice(0, 2)).toEqual([{ width: 200, height: 100 }, { width: 300, height: 400 }])
  await d.edit({ type: 'crop', pages: [0] })
  expect(d.info().pages[0]).toEqual({ width: 595, height: 842 })
  expect(() => d.edit({ type: 'crop', pages: [0], margins: { left: 400, right: 300, top: 0, bottom: 0 } })).toThrow(/çok küçük/)
  d.close()
})

test.each([0, 90, 180, 270])('katman %i derece dönük sayfada görünen yere oturur ve kaldırılır', async (rotate) => {
  const src = await makePdf({ rotate })
  const { width: w, height: h } = (() => { const d = open(src); const p = d.info().pages[0]; d.close(); return p })()
  const pdf = await overlay([{ w, h, items: [{ kind: 'box', rect: { x: 20, y: 30, w: 60, h: 40 }, color: [200, 0, 0] }, { kind: 'text', text: 'Şığ İyi', x: w / 2, y: 100, size: 14, align: 'center', bold: true }, { kind: 'image', bytes: PNG, rect: { x: 100, y: 200, w: 40, h: 14 } }] }])
  const d = await after(src, { type: 'overlay', pdf, tag: 'x', under: false, pages: [{ page: 0, source: 0 }, { page: 1, source: 0 }] })
  expect(dark(d, 0, 50, 50)).toEqual([200, 0, 0])
  expect(dark(d, 0, 105, 206)[0]).toBeGreaterThan(200)
  expect(words(d)).toContain('Şığ İyi')
  await d.edit({ type: 'removeOverlay', tag: 'x', pages: [0] })
  expect(dark(d, 0, 50, 50)).toEqual([255, 255, 255])
  expect(dark(d, 1, 50, 50)).toEqual([200, 0, 0])
  expect(() => d.edit({ type: 'removeOverlay', tag: 'x', pages: [2] })).toThrow(/yok/)
  d.close()
})

test('bağlantı: adres, sayfa, metinden bulma, kaldırma', async () => {
  const d = await after(await makePdf({ pages: ['Bak https://medpdf.example/a?b=1 tamam', 'iki'] }), { type: 'links', items: [{ page: 0, rect: { x: 10, y: 20, w: 100, h: 30 }, target: 1 }] })
  const found = d.webLinks(0, 2)
  expect(found.map((f) => f.uri)).toEqual(['https://medpdf.example/a?b=1'])
  await d.edit({ type: 'links', items: found })
  const l = d.links(0)
  expect(l.map((x) => [x.page, x.uri])).toEqual([[1, null], [null, 'https://medpdf.example/a?b=1']])
  expect(l[0].rect.x).toBeCloseTo(10, 0); expect(l[0].rect.y).toBeCloseTo(20, 0); expect(l[0].rect.w).toBeCloseTo(100, 0)
  expect(d.webLinks(0, 2)).toEqual([])
  await d.edit({ type: 'unlink', pages: [0] })
  expect(d.links(0)).toEqual([])
  d.close()
})

test('yer imi: ekleme, alt düzey, ad, hedef, silme', async () => {
  const d = await after(await makePdf(), { type: 'bookmark', op: 'add', items: [{ title: 'Giriş', page: 0 }, { title: 'Şema', page: 1 }] }, { type: 'bookmark', op: 'add', items: [{ title: 'Alt', page: 2, parent: [1] }] })
  expect(d.info().outline).toEqual([{ title: 'Giriş', page: 0, children: [] }, { title: 'Şema', page: 1, children: [{ title: 'Alt', page: 2, children: [] }] }])
  await d.edit({ type: 'bookmark', op: 'rename', path: [1, 0], title: 'İç' })
  await d.edit({ type: 'bookmark', op: 'aim', path: [1, 0], page: 0, y: 10 })
  await d.edit({ type: 'bookmark', op: 'delete', path: [0] })
  expect(d.info().outline).toEqual([{ title: 'Şema', page: 1, children: [{ title: 'İç', page: 0, children: [] }] }])
  d.close()
})

test('birleştirme, bölme, yaprak düzeni, resimden ve yazıdan PDF', async () => {
  const out = await merge(env, [{ name: 'a.pdf', bytes: await makePdf() }, { name: 'r.png', bytes: PNG }, { name: 'b.pdf', bytes: await makePdf({ pages: ['son'] }) }], true)
  const d = open(out)
  expect(d.pageCount).toBe(5)
  expect(d.info().outline.map((o) => [o.title, o.page])).toEqual([['a', 0], ['r', 3], ['b', 4]])
  expect(words(d, 4)).toContain('son')
  d.close()
  const parts = (await split(env, out, '', [[0, 4], [1]])).map((b) => open(b))
  expect(parts.map((p) => [p.pageCount, words(p, p.pageCount - 1)])).toEqual([[2, 'son'], [1, 'Ikinci sayfa']])
  parts.forEach((p) => p.close())
  const sized = await splitBySize(env, out, '', 1)
  expect(sized).toHaveLength(5)
  expect(await splitBySize(env, out, '', 1e9)).toHaveLength(1)
  const n = open(await nup(env, out, '', 2, 2)); expect(n.pageCount).toBe(2); expect(words(n)).toContain('Ikinci'); n.close()
  const img = open(await imagesToPdf(env, [PNG, PNG], 'a4')); expect(img.info().pages[0].width).toBeCloseTo(841.89, 0); expect(img.pageCount).toBe(2); img.close()
  const t = open(await textToPdf(env, Array(60).fill('Çığ düştü').join('\n'))); expect(t.pageCount).toBe(2); expect(words(t)).toContain('Çığ düştü'); t.close()
  await expect(merge(env, [{ name: 'p.pdf', bytes: await makePdf({ password: 'x' }) }], false)).rejects.toThrow(/p.pdf parolalı/)
})

test('parola: yalnızca izin, açma parolası ve kaldırma', async () => {
  const d = open(await makePdf())
  const locked = d.protect('aç', 'yetki', (0xfffff0c0 | 0) | 4)
  d.close()
  expect(() => open(locked)).toThrow(/parola/i)
  const user = open(locked, 'aç')
  expect(user.isOwner()).toBe(false)
  expect(user.properties().allowed).toEqual({ print: true, change: false, copy: false, note: false })
  user.close()
  const owner = open(locked, 'yetki')
  expect(owner.isOwner()).toBe(true)
  const free = owner.protect('', '', 0)
  owner.close()
  const f = open(free); expect(f.info().encrypted).toBe(false); expect(words(f)).toBe('Birinci sayfa'); f.close()
  expect(Buffer.from(locked).toString('latin1')).toMatch(/\/AESV3/)
})

const secret = (b: Uint8Array): boolean => { const t = Buffer.from(b).toString('latin1'); return t.includes('GIZLI') || t.includes(Buffer.from('GIZLI').toString('hex').toUpperCase()) }
test('karartma metni dosyadan siler; resim ya da çizim varsa sayfa görüntü olur', async () => {
  const src = await makePdf({ pages: ['acik GIZLI bilgi', 'iki'] })
  const d = open(src)
  expect(words(d)).toContain('GIZLI')
  const [hit] = d.search('GIZLI')
  await d.edit({ type: 'redact', items: [{ page: 0, rect: hit.rects[0] }] })
  const out = d.save(false); d.close()
  const r = open(out)
  expect(words(r)).toContain('acik'); expect(words(r)).toContain('bilgi'); expect(words(r)).not.toMatch(/G|Z|L/)
  expect(dark(r, 0, hit.rects[0].x + 10, hit.rects[0].y + 5)).toEqual([0, 0, 0])
  r.close()
  const raw = await PDFDocument.load(out)
  const streams = raw.context.enumerateIndirectObjects().map(([, o]) => { try { return Buffer.from((o as never as { getContents(): Uint8Array }).getContents()).toString('latin1') } catch { return '' } })
  expect(streams.some((s) => secret(Buffer.from(s)))).toBe(false)

  const p = await PDFDocument.load(src)
  p.getPage(0).drawImage(await p.embedPng(PNG), { x: 100, y: 700, width: 200, height: 70 })
  p.getPage(0).drawRectangle({ x: 300, y: 100, width: 50, height: 50, color: rgb(0, 0, 1) })
  const e = await after(await p.save(), { type: 'redact', items: [{ page: 0, rect: { x: 110, y: 80, w: 50, h: 30 } }] })
  expect(e.text(0)).toEqual([])
  expect(dark(e, 0, 130, 95)[0]).toBeLessThan(20)
  expect(dark(e, 0, 325, 717)[2]).toBeGreaterThan(200)
  expect(e.info().pages[0]).toEqual({ width: 595, height: 842 })
  e.close()
})

test('küçültme büyük resmi ufaltır, görüntü aynı kalır', async () => {
  const [w, h] = [1600, 1200]
  const px = Buffer.alloc(w * h * 4, 255)
  for (let i = 0; i < w * h; i++) { px[i * 4] = (i % w) / 7; px[i * 4 + 1] = (i / w) / 5; px[i * 4 + 2] = (i * 7919) % 60 }
  const doc = await PDFDocument.create()
  doc.addPage([400, 300]).drawImage(await doc.embedJpg(jpeg.encode({ data: px, width: w, height: h }, 95).data), { x: 0, y: 0, width: 400, height: 300 })
  const src = await doc.save()
  const a = open(src); const before = dark(a, 0, 300, 200); a.close()
  const d = await after(src, { type: 'shrink', dpi: 96, quality: 60 })
  const small = d.save(false)
  expect(small.length).toBeLessThan(src.length / 4)
  dark(d, 0, 300, 200).forEach((v, i) => expect(Math.abs(v - before[i])).toBeLessThan(25))
  d.close()
})

test('gizli bilgi temizleme', async () => {
  const p = await PDFDocument.load(await makePdf({ attachments: { 'sir.txt': 'EKGIZLI' }, pageAttachment: true }))
  p.setAuthor('YAZARGIZLI'); p.addJavaScript('x', 'app.alert("BETIK")')
  const out = await sanitize(env, await p.save({ useObjectStreams: false }), { meta: true, scripts: true, files: true, notes: true, links: true, forms: false })
  const d = open(out)
  expect(d.info()).toMatchObject({ title: '', attachments: [] })
  expect(d.pageAttachments(0, 3)).toEqual([])
  expect(env.m.FPDFDoc_GetJavaScriptActionCount(d.doc)).toBe(0)
  expect(words(d)).toBe('Birinci sayfa')
  d.close()
  expect((await PDFDocument.load(out)).getAuthor()).toBeUndefined()
  expect(Buffer.from(out).toString('latin1')).not.toMatch(/BETIK|sir\.txt|not\.txt/)
})

test('belge bilgileri ve düzleştirme', async () => {
  const d = await after(await makePdf(), { type: 'meta', values: { Title: 'Yeni ığş', Author: 'Biri' } }, { type: 'notes', notes: [{ kind: 'rect', page: 0, x: 50, y: 50, w: 100, h: 60, width: 2, color: [255, 0, 0] }] }, { type: 'flatten', pages: [0] })
  expect(d.properties()).toMatchObject({ title: 'Yeni ığş', author: 'Biri' })
  expect(d.notes(0, 1)).toEqual([])
  expect(dark(d, 0, 100, 51)[1]).toBeLessThan(120)
  d.close()
})
