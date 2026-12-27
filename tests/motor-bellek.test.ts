/** Büyük taranmış belgeler: motorun wasm belleği dosya boyuna göre sınırlı kalmalı, biriken yük belge yenilenerek bırakılmalı. */
import { randomFillSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { Session } from '../src/engine/session'
import { assemble, type Applied } from '../src/shared/engine-wire'
import { scanPdf } from './fixtures'

const wasm = readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))
const MB = 2 ** 20
const heap = (m: WrappedPdfiumModule): number => (m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8.length
const noise = (size: number) => (): Uint8Array => randomFillSync(new Uint8Array(size))

test('90 MB taranmış belge açılıp gezilip düzenlenip kaydedilince wasm belleği belgenin iki katını bulmaz', async () => {
  const m = await loadPdfium(wasm)
  const src = scanPdf(90, noise(MB))
  const d = PdfDocument.open(m, src)
  d.pageAttachments(0, 90)
  void d.edit({ type: 'rotate', pages: [3], by: 90 })
  const out = d.save(true)
  expect(Buffer.compare(out.subarray(0, src.length), src)).toBe(0)
  const again = PdfDocument.open(m, d.save(false))
  expect(again.pageCount).toBe(90)
  expect(again.info().pages[3].width).toBe(842)
  again.close(); d.close()
  expect(heap(m) / src.length).toBeLessThan(2)
})

const wide = (r: Applied): number[] => r.info.pages.flatMap((p, i) => p.width === 842 ? [i] : [])
const wideIn = (m: WrappedPdfiumModule, b: Uint8Array): number[] => { const d = PdfDocument.open(m, b); try { return d.info().pages.flatMap((p, i) => p.width === 842 ? [i] : []) } finally { d.close() } }
const turn = (page: number): unknown[] => [{ type: 'rotate', pages: [page], by: 90 }, false]

test('gezilen sayfalar kayda eklenmez; bütün dosya değil yalnızca eklenen baytlar döner', async () => {
  const m = await loadPdfium(wasm)
  const s = new Session(m)
  let bytes = scanPdf(20, noise(MB))
  const size = bytes.length
  await s.handle('open', [bytes, ''])
  for (const page of [2, 7]) {
    // Arka plandaki ek taraması bütün sayfaları açar.
    await s.handle('pageAttachments', [0, 20])
    const r = await s.handle('apply', turn(page)) as Applied
    expect('tail' in r ? r.tail.length : Infinity).toBeLessThan(1.1 * MB)
    bytes = assemble(bytes, r)
  }
  expect(bytes.length).toBeGreaterThan(size)
  expect(wideIn(m, bytes)).toEqual([2, 7])
  // Başka bir sürümün baytlarına eklenmez.
  const r = await s.handle('apply', turn(4)) as Applied
  expect(() => assemble(scanPdf(20, noise(MB)), r)).toThrow('uymuyor')
})

test('yük sınırı aşılınca belge yenilenir; kaydedilmiş düzenleme korunur', async () => {
  const m = await loadPdfium(wasm)
  const s = new Session(m, 4 * MB)
  let bytes = scanPdf(20, noise(MB))
  await s.handle('open', [bytes, ''])
  const first = await s.handle('apply', turn(2)) as Applied
  bytes = assemble(bytes, first)
  expect(wide(first)).toEqual([2])
  const before = s.document
  await s.handle('pageAttachments', [0, 20])
  expect(wide({ info: await s.handle('info', []) } as Applied)).toEqual([2])
  expect(s.document).not.toBe(before)
  // Sonraki düzenleme öncekinin üstüne gelir.
  bytes = assemble(bytes, await s.handle('apply', turn(5)) as Applied)
  expect(wideIn(m, bytes)).toEqual([2, 5])
})

test('birden çok sayfayı değiştiren iş, arada belge yenilense de bütün sayfalara işler', async () => {
  const m = await loadPdfium(wasm)
  const s = new Session(m, MB)
  let bytes = scanPdf(12, noise(MB))
  await s.handle('open', [bytes, ''])
  const before = s.document
  const all = Array.from({ length: 12 }, (_, i) => i)
  const r = await s.handle('apply', [{ type: 'many', edits: all.map((page) => ({ type: 'rotate', pages: [page], by: 90 })) }, false]) as Applied
  expect(s.document).not.toBe(before)
  bytes = assemble(bytes, r)
  expect(wideIn(m, bytes)).toEqual(all)
  // Yenilenen belgenin üstüne yapılan değişiklik de aynı sürüme oturur.
  bytes = assemble(bytes, await s.handle('apply', turn(0)) as Applied)
  expect(wideIn(m, bytes)).toEqual(all.slice(1))
})

test('tam kayıt isteyen işte belge, verilen baytlardan yeniden açılır', async () => {
  const m = await loadPdfium(wasm)
  const s = new Session(m)
  const src = scanPdf(3, noise(1000))
  await s.handle('open', [src, ''])
  const before = s.document
  const r = await s.handle('apply', [{ type: 'delete', pages: [1] }, true]) as Applied
  const bytes = assemble(src, r)
  expect(r.info.pages.length).toBe(2)
  expect(bytes.length).toBeLessThan(src.length)
  expect(s.document).not.toBe(before)
  // Ardından gelen küçük değişiklik bu sürümün üstüne eklenir.
  expect(wideIn(m, assemble(bytes, await s.handle('apply', turn(1)) as Applied))).toEqual([1])
})

test('bütün sayfalar değişince eski görüntüler ara kayıtta tutulmaz', async () => {
  const m = await loadPdfium(wasm)
  const s = new Session(m)
  const src = scanPdf(40, noise(MB))
  await s.handle('open', [src, ''])
  const r = await s.handle('apply', [{ type: 'many', edits: Array.from({ length: 40 }, (_, page) => ({ type: 'removeObject', page, index: 0 })) }, false]) as Applied
  expect(assemble(src, r).length).toBeLessThan(MB)
})
