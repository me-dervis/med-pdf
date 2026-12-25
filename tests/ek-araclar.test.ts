import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { degrees, PDFDocument, rgb, StandardFonts } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { signPdf } from '../src/signer/pdf-sign'
import { exportText } from '../src/worker/export'
import { blankPages, booklet, dropImages, dropNotes, dropSignatures, fullInfo, headline, layerFrom, onePage, photoRects, repair, resize, unlockForm, wash } from '../src/worker/extra'
import type { Env } from '../src/worker/jobs'
import { PNG } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
const open = async <T>(b: Uint8Array, fn: (d: PdfDocument) => T | Promise<T>): Promise<T> => { const d = PdfDocument.open(env.m, b); try { return await fn(d) } finally { d.close() } }
const flatText = (d: PdfDocument, i: number): string => d.text(i).map((t) => t.text.trim()).join(' ').replace(/\s+/g, ' ').trim()
const pixel = (d: PdfDocument, page: number, x: number, y: number): number[] => { const b = d.render(page, 1); const o = (Math.round(y) * b.width + Math.round(x)) * 4; return [...b.data.subarray(o, o + 3)] }

async function doc(texts: string[], o: { size?: [number, number]; rotate?: number } = {}): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const f = await p.embedFont(StandardFonts.Helvetica)
  for (const t of texts) { const g = p.addPage(o.size ?? [300, 400]); if (t) g.drawText(t, { x: 30, y: 350, size: 20, font: f }); if (o.rotate) g.setRotation(degrees(o.rotate)) }
  return p.save()
}

test('sayfa boyutu: A4 olur, yazı büyür ve sayfada kalır; dönük ve kırpılmış sayfada da', async () => {
  for (const rotate of [0, 90, 180, 270]) {
    const out = await resize(env, await doc(['Merhaba'], { rotate }), [0], 'a4', 0)
    await open(out, (d) => {
      const s = d.info().pages[0]
      expect([Math.round(s.width), Math.round(s.height)]).toEqual(rotate % 180 ? [842, 595] : [595, 842])
      const t = d.text(0)[0]
      expect(flatText(d, 0)).toBe('Merhaba')
      expect(t.x >= 0 && t.y >= 0 && t.x + t.w <= s.width && t.y + t.h <= s.height).toBe(true)
    })
  }
  const p = await PDFDocument.create()
  const g = p.addPage([300, 400])
  g.drawRectangle({ x: 0, y: 0, width: 300, height: 400, color: rgb(1, 0, 0) })
  g.setCropBox(100, 100, 100, 200)
  // Kırpılıp gizlenen kırmızı, yeni boşlukta görünmemeli.
  await open(await resize(env, await p.save(), [0], 'a4', 0), (d) => { expect(pixel(d, 0, 20, 420)).toEqual([255, 255, 255]); expect(pixel(d, 0, 297, 420)).toEqual([255, 0, 0]) })
})

test('tek uzun sayfa ve kitapçık sırası; dönük sayfa düz durur', async () => {
  await open(await onePage(env, await doc(['Bir', 'Iki', 'Uc']), 10), (d) => {
    const { pages } = d.info()
    expect([pages.length, pages[0].width, pages[0].height]).toEqual([1, 300, 1220])
    expect(d.text(0).map((t) => [t.text.trim(), Math.round(t.y / 410)])).toEqual([['Bir', 0], ['Iki', 1], ['Uc', 2]])
  })
  await open(await booklet(env, await doc(['s1', 's2', 's3', 's4', 's5']), 'a4'), (d) => {
    expect(d.pageCount).toBe(4)
    const row = (i: number): (string | null)[] => { const t = d.text(i); return [t.find((x) => x.x < 421)?.text.trim() ?? null, t.find((x) => x.x > 421)?.text.trim() ?? null] }
    expect([0, 1, 2, 3].map(row)).toEqual([[null, 's1'], ['s2', null], [null, 's3'], ['s4', 's5']])
  })
  for (const rotate of [90, 180, 270]) {
    const src = await doc(['Donuk'], { rotate })
    const want = await open(src, (d) => d.text(0)[0])
    await open(await onePage(env, src, 0), (d) => { const t = d.text(0)[0]; expect([t.x, t.y, t.w, t.h].map(Math.round)).toEqual([want.x, want.y, want.w, want.h].map(Math.round)) })
  }
})

test('boş sayfa: leke sayılmaz, yazı ve resim sayılır', async () => {
  const p = await PDFDocument.load(await doc(['Yazi', '', '', '']))
  p.getPage(2).drawRectangle({ x: 50, y: 50, width: 3, height: 3 })
  p.getPage(3).drawRectangle({ x: 50, y: 50, width: 90, height: 90, color: rgb(0.4, 0.4, 0.4) })
  const b = await p.save()
  expect(await blankPages(env, b, '', false)).toEqual([1, 2])
  expect(await blankPages(env, b, '', true)).toEqual([1])
})

test('renkler: gri, negatif, gece ve kaldırınca özgün; yazı aranır kalır', async () => {
  const p = await PDFDocument.load(await doc(['Renk']))
  p.getPage(0).drawRectangle({ x: 100, y: 100, width: 100, height: 100, color: rgb(1, 0, 0) })
  const b = await p.save()
  const shown = async (look: string): Promise<number[][]> => {
    const { over, under } = await wash(env, [{ width: 300, height: 400 }], look)
    return open(b, async (d) => {
      await d.edit({ type: 'overlay', tag: 'renk', under: true, pages: [{ page: 0, source: 0 }], pdf: under })
      await d.edit({ type: 'overlay', tag: 'renk', under: false, pages: [{ page: 0, source: 0 }], pdf: over })
      expect(d.search('Renk')).toHaveLength(1)
      const now = [pixel(d, 0, 10, 390), pixel(d, 0, 150, 250)]
      await d.edit({ type: 'removeOverlay', tag: 'renk', pages: [0] })
      expect(pixel(d, 0, 150, 250)).toEqual([255, 0, 0])
      return now
    })
  }
  const [white, red] = await shown('gray')
  expect(white).toEqual([255, 255, 255]); expect(Math.max(...red) - Math.min(...red)).toBeLessThan(4); expect(red[0]).toBeLessThan(140)
  expect(await shown('invert')).toEqual([[0, 0, 0], [0, 255, 255]])
  const [ground] = await shown('night')
  expect(Math.max(...ground)).toBeLessThan(60)
  expect((await shown('contrast'))[0]).toEqual([0, 0, 0])
  expect((await shown('paper'))[0][2]).toBeLessThan(220)
})

test('üstüne belge koyma: az sayfalı şablonun son sayfası tekrar eder', async () => {
  const src = await doc(['Bir', 'Iki', 'Uc'])
  const pdf = await layerFrom(env, await doc(['ANTET', 'DEVAM'], { size: [150, 200] }), Array.from({ length: 3 }, () => ({ width: 300, height: 400 })))
  await open(src, async (d) => { await d.edit({ type: 'overlay', tag: 'belge', under: true, pages: [0, 1, 2].map((page) => ({ page, source: page })), pdf }); expect(['ANTET', 'DEVAM'].map((w) => d.search(w).map((h) => h.page))).toEqual([[0], [1, 2]]) })
})

test('imza, not, resim silinir; geri kalan durur', async () => {
  const signed = await signPdf(await doc(['Sozlesme']), { page: 0, rect: { x: 20, y: 200, w: 200, h: 70 }, image: PNG, name: 'x', reason: '' }, 2048, async () => Buffer.alloc(64, 1))
  await open(signed, (d) => expect(d.info().signatures).toBe(1))
  const clean = await dropSignatures(env, signed)
  await open(clean, (d) => { expect(d.info().signatures).toBe(0); expect(flatText(d, 0)).toBe('Sozlesme') })
  expect(Buffer.from(clean).includes('/ByteRange')).toBe(false)

  const noted = await open(await doc(['Notlu']), async (d) => { await d.edit({ type: 'notes', notes: [{ page: 0, color: [1, 0, 0], kind: 'comment', x: 50, y: 50, text: 'gizli-not' }] }); return d.save(false) })
  await open(noted, async (d) => expect((await d.marks(0)).notes).toHaveLength(1))
  await open(await dropNotes(env, noted), async (d) => { expect((await d.marks(0)).notes).toHaveLength(0); expect(flatText(d, 0)).toBe('Notlu') })

  const p = await PDFDocument.load(await doc(['Resimli']))
  p.getPage(0).drawImage(await p.embedPng(PNG), { x: 50, y: 50, width: 100, height: 100 })
  const r = await dropImages(env, await p.save())
  expect(r.count).toBe(1)
  expect(Buffer.from(r.bytes).includes('/Subtype/Image') || Buffer.from(r.bytes).includes('/Subtype /Image')).toBe(false)
  await open(r.bytes, (d) => { expect(flatText(d, 0)).toBe('Resimli'); expect(pixel(d, 0, 100, 300)).toEqual([255, 255, 255]) })
  expect((await dropImages(env, await doc(['Yok']))).count).toBe(0)
})

test('form kilidi açılır', async () => {
  const p = await PDFDocument.create()
  const f = p.getForm().createTextField('ad')
  f.addToPage(p.addPage([300, 400]), { x: 50, y: 300, width: 100, height: 20 })
  f.enableReadOnly()
  const b = await p.save()
  await open(b, async (d) => expect((await d.marks(0)).fields[0].readOnly).toBe(true))
  const r = await unlockForm(env, b)
  expect(r.count).toBeGreaterThan(0)
  await open(r.bytes, async (d) => expect((await d.marks(0)).fields[0].readOnly).toBe(false))
})

test('onarma: başına çöp eklenmiş, dizini silinmiş ve yarım kalmış dosya; PDF olmayan reddedilir', async () => {
  const p = await PDFDocument.load(await doc(['Bir', 'Iki']))
  const good = Buffer.from(await p.save({ useObjectStreams: false }))
  const cut = good.subarray(0, good.lastIndexOf('xref'))
  for (const b of [Buffer.concat([Buffer.from('x'.repeat(3000)), good]), cut]) {
    const r = await repair(env, b)
    expect(r.pages).toBe(2)
    await open(r.bytes, (d) => expect(flatText(d, 1)).toBe('Iki'))
  }
  await expect(repair(env, Buffer.from('bu bir pdf degil'))).rejects.toThrow('onarılamadı')
})

test('ad önerisi en iri yazıdır; bilgi raporu içeriği sayar', async () => {
  const p = await PDFDocument.load(await doc(['kucuk yazi']))
  p.getPage(0).drawText('Kira Sozlesmesi', { x: 30, y: 250, size: 30 })
  p.setAuthor('Ayşe')
  const b = await p.save()
  expect(await headline(env, b, '')).toBe('Kira Sozlesmesi')
  const { text } = await fullInfo(env, b)
  for (const w of ['Sayfa sayısı: 1', '106 × 141 mm', 'Yazar: Ayşe', 'Helvetica, gömülü değil', 'JavaScript: yok']) expect(text).toContain(w)
})

test('CSV, Markdown ve XML', async () => {
  const p = await PDFDocument.create()
  const g = p.addPage([500, 500])
  g.drawText('Fiyat Listesi', { x: 40, y: 450, size: 26 })
  g.drawText('Bu listedeki fiyatlar yil sonuna kadar gecerlidir ve degisebilir.', { x: 40, y: 420, size: 12 })
  ;[['Urun', 'Adet', 'Tutar'], ['Kalem', '3', '12,50'], ['Defter', '10', '99,00'], ['Silgi', '4', '8,00']].forEach((r, y) => r.forEach((c, x) => g.drawText(c, { x: 40 + x * 150, y: 360 - y * 20, size: 12 })))
  const b = await p.save()
  const out = async (f: string): Promise<string> => Buffer.from(await exportText(env, b, '', [0], f, { title: 'a&b', comma: true })).toString('utf8')
  expect(await out('csv')).toContain('Kalem;3;12,50\r\n')
  const md = await out('md')
  expect(md).toMatch(/^# Fiyat Listesi/)
  expect(md).toContain('| Urun | Adet | Tutar |\n| --- | --- | --- |\n| Kalem | 3 | 12,50 |')
  expect(await out('xml')).toContain('<belge ad="a&amp;b">')
  expect(await out('xml')).toContain('<hucre>Defter</hucre>')
})

test('fotoğraf ayırma: iki ayrı resim iki parça, küçük leke sayılmaz', () => {
  const [w, h] = [1000, 800]
  const data = new Uint8Array(w * h * 4).fill(250)
  const box = (x: number, y: number, bw: number, bh: number): void => { for (let j = y; j < y + bh; j++) for (let i = x; i < x + bw; i++) { const o = (j * w + i) * 4; data[o] = (i * 7) % 160; data[o + 1] = (j * 5) % 160; data[o + 2] = 60 } }
  box(80, 80, 320, 240); box(560, 400, 300, 320); box(500, 60, 30, 30)
  const r = photoRects({ width: w, height: h, data })
  expect(r).toHaveLength(2)
  for (const [i, e] of [[80, 80, 320, 240], [560, 400, 300, 320]].entries()) [r[i].x, r[i].y, r[i].w, r[i].h].forEach((v, k) => expect(Math.abs(v - e[k])).toBeLessThanOrEqual(8))
})
