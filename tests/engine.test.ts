import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, test } from 'vitest'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { makePdf } from './fixtures'

let m: WrappedPdfiumModule
beforeAll(async () => {
  m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
})
const open = (b: Uint8Array, pw?: string): PdfDocument => PdfDocument.open(m, b, pw)
const pageTexts = (d: PdfDocument): string[] =>
  Array.from({ length: d.pageCount }, (_, i) => d.text(i).map((r) => r.text).join(' ').trim())
const has = (b: Uint8Array, s: string): boolean => Buffer.from(b).includes(s)

test('bilgi ve metin okunur', async () => {
  const d = open(await makePdf())
  expect(d.info()).toMatchObject({ title: 'Deneme belgesi', signatures: 0, encrypted: false, attachments: [] })
  expect(pageTexts(d)).toEqual(['Birinci sayfa', 'Ikinci sayfa', 'Ucuncu sayfa'])
  d.close()
})

test('sayfa çizilir: beyaz zemin üzerinde koyu yazı', async () => {
  const d = open(await makePdf())
  const b = d.render(0, 1)
  expect([b.width, b.height, b.data.length]).toEqual([595, 842, 595 * 842 * 4])
  expect([...b.data.slice(0, 4)]).toEqual([255, 255, 255, 255])
  expect(b.data.some((v, i) => i % 4 === 0 && v < 60)).toBe(true)
  d.close()
})

test('arama konumu sol üst kökenli; döndürülmüş sayfada da sayfa içinde', async () => {
  const d = open(await makePdf())
  const [hit, ...rest] = d.search('IKINCI')
  expect(rest).toHaveLength(0)
  expect(hit.page).toBe(1)
  expect(hit.rects[0].x).toBeGreaterThan(65)
  expect(hit.rects[0].x).toBeLessThan(80)
  expect(hit.rects[0].y).toBeGreaterThan(70)
  expect(hit.rects[0].y).toBeLessThan(110)
  d.close()
  const r = open(await makePdf({ rotate: 90 }))
  expect(r.info().pages[0]).toEqual({ width: 842, height: 595 })
  const q = r.search('Birinci')[0].rects[0]
  expect(q.h).toBeGreaterThan(q.w)
  expect(q.x).toBeGreaterThan(700)
  r.close()
})

test('belge ekleri ve sayfa ekleri açılır', async () => {
  const d = open(await makePdf({ attachments: { 'a.txt': 'merhaba', 'şartname.txt': 'ığüşöç' }, pageAttachment: true }))
  const list = [...d.info().attachments, ...d.pageAttachments(0, 99)]
  expect(list.map((a) => a.name).sort()).toEqual(['a.txt', 'not.txt', 'şartname.txt'])
  const read = (n: string): string => new TextDecoder().decode(d.attachment(list.find((a) => a.name === n)!.key))
  expect(read('a.txt')).toBe('merhaba')
  expect(read('şartname.txt')).toBe('ığüşöç')
  expect(read('not.txt')).toBe('sayfa eki')
  expect(list.find((a) => a.name === 'not.txt')!.page).toBe(0)
  d.close()
})

test('ek ekleme ve silme kayıttan sonra kalıcı', async () => {
  const d = open(await makePdf())
  d.edit({ type: 'attach', name: 'yeni.txt', bytes: new TextEncoder().encode('içerik') })
  const saved = d.save(false)
  d.close()
  const e = open(saved)
  expect(e.info().attachments.map((a) => [a.name, a.size])).toEqual([['yeni.txt', 7]])
  e.edit({ type: 'detach', key: 'd:0' })
  const again = open(e.save(false))
  expect(again.info().attachments).toEqual([])
  again.close(); e.close()
})

test('döndür, taşı, sil, ekle', async () => {
  const d = open(await makePdf())
  d.edit({ type: 'rotate', pages: [0], by: 90 })
  expect(d.info().pages[0]).toEqual({ width: 842, height: 595 })
  d.edit({ type: 'move', from: 0, to: 2 })
  expect(pageTexts(d)).toEqual(['Ikinci sayfa', 'Ucuncu sayfa', 'Birinci sayfa'])
  d.edit({ type: 'delete', pages: [1] })
  d.edit({ type: 'insert', bytes: await makePdf({ pages: ['Eklenen'] }), at: 1 })
  const e = open(d.save(false))
  expect(pageTexts(e)).toEqual(['Ikinci sayfa', 'Eklenen', 'Birinci sayfa'])
  expect(() => e.edit({ type: 'delete', pages: [0, 1, 2] })).toThrow('en az bir sayfa')
  expect(() => e.edit({ type: 'delete', pages: [9] })).toThrow()
  e.close(); d.close()
})

test('artımlı kayıt özgün baytları korur', async () => {
  const src = await makePdf()
  const d = open(src)
  d.edit({ type: 'rotate', pages: [0], by: 90 })
  const out = d.save(true)
  expect(Buffer.from(out.slice(0, src.length)).equals(Buffer.from(src))).toBe(true)
  const e = open(out)
  expect(e.info().pages[0].width).toBe(842)
  e.close(); d.close()
})

test('tam kayıt silinen eki dosyadan gerçekten atar', async () => {
  const d0 = open(await makePdf())
  d0.edit({ type: 'attach', name: 'gizli.txt', bytes: new TextEncoder().encode('COKGIZLIVERI') })
  const src = d0.save(false)
  d0.close()
  const d = open(src)
  d.edit({ type: 'detach', key: 'd:0' })
  const out = d.save(false)
  const e = open(out)
  expect(e.info().attachments).toEqual([])
  expect(out.length).toBeLessThan(src.length)
  expect(has(out, 'gizli.txt')).toBe(false)
  expect(has(out, 'COKGIZLIVERI')).toBe(false)
  e.close(); d.close()
})

test('parola sorulur, yanlış parola reddedilir', async () => {
  const b = await makePdf({ password: 'dogru' })
  expect(() => open(b)).toThrow('parolayla')
  expect(() => open(b, 'yanlis')).toThrow('parolayla')
  const d = open(b, 'dogru')
  expect(d.info().encrypted).toBe(true)
  const saved = d.save(false)
  expect(() => open(saved)).toThrow('parolayla') // kayıt korumayı düşürmez
  open(saved, 'dogru').close()
  d.close()
})

test('bozuk dosyalar motoru düşürmez', async () => {
  const good = await makePdf({ compress: true, attachments: { a: 'b' } })
  expect(() => open(new Uint8Array())).toThrow()
  expect(() => open(new TextEncoder().encode('bu pdf degil'))).toThrow('geçerli bir PDF değil')
  let seed = 42
  const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  for (let i = 0; i < 300; i++) {
    const b = i % 3 ? good.slice() : good.slice(0, rnd(good.length))
    for (let k = 0; k < 8 && b.length; k++) b[rnd(b.length)] = rnd(256)
    let d: PdfDocument | undefined
    try { d = open(b); d.info(); if (d.pageCount) { d.render(0, 0.2); d.text(0) } }
    catch (e) { expect((e as Error).name, String((e as Error).stack)).toBe('Error') }
    finally { d?.close() }
  }
  const d = open(good); expect(d.pageCount).toBe(3); d.close()
})
