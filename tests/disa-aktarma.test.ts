import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { inflateRawSync } from 'node:zlib'
import { PDFDocument, rgb } from '@cantoo/pdf-lib'
import UTIF from 'utif2'
import { beforeAll, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { exportImages, exportText, extractImages } from '../src/worker/export'
import type { Env } from '../src/worker/jobs'
import { layout, textOf, type Para, type Table } from '../src/worker/layout'
import { numberOf } from '../src/worker/writers'
import { makePdf, PNG } from './fixtures'

let env: Env
let report: Uint8Array
beforeAll(async () => {
  env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined }
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  const put = (t: string, x: number, y: number, size = 11, color = rgb(0, 0, 0)): void => p.drawText(t, { x, y: 842 - y, size, font, color })
  put('Yıllık Satış Özeti', 72, 80, 24)
  put('Bu yıl satışlar geçen yıla göre belirgin biçimde arttı ve bütün bölgelerde hedefin üs-', 72, 120)
  put('tüne çıkıldı. Ayrıntılar aşağıdaki tabloda yer alıyor.', 72, 135)
  put('Kırmızı uyarı & <not>', 72, 170, 11, rgb(1, 0, 0))
  ;[['Bölge', 'Adet', 'Tutar'], ['İç Anadolu', '1.250', '12.345,60'], ['Güney', '980', '9.100,00'], ['Doğu Karadeniz', '0042', '%18']].forEach((r, i) => r.forEach((c, k) => put(c, [72, 250, 380][k], 220 + i * 20)))
  p.drawImage(await doc.embedPng(PNG), { x: 72, y: 842 - 420, width: 200, height: 70 })
  put('Son paragraf resimden sonra gelir.', 72, 460)
  const q = doc.addPage([595, 842])
  // Gazete düzeni: iki sütun tablo sanılmamalı.
  for (const [x, w] of [[72, 'Sol'], [320, 'Sağ']] as const) for (let i = 0; i < 5; i++) q.drawText(`${w} sütunun ${i + 1}. satırı buraya kadar uzuyor`, { x, y: 740 - i * 15, size: 10, font })
  report = await doc.save()
})
const unzip = (b: Uint8Array): Record<string, string> => {
  const z = Buffer.from(b); const out: Record<string, string> = {}
  for (let i = z.readUInt32LE(z.length - 6), n = z.readUInt16LE(z.length - 12); n--;) {
    const [size, len, at] = [z.readUInt32LE(i + 20), z.readUInt16LE(i + 28), z.readUInt32LE(i + 42)]
    const start = at + 30 + z.readUInt16LE(at + 26)
    out[z.toString('utf8', i + 46, i + 46 + len)] = inflateRawSync(z.subarray(start, start + size)).toString()
    i += 46 + len
  }
  return out
}
const run = (f: string, pages = [0, 1]): Promise<Uint8Array> => exportText(env, report, '', pages, f, { title: 'Özet <1>', comma: true })
const keep = (n: string, b: Uint8Array): void => { if (process.env.CIKTI) writeFileSync(`${process.env.CIKTI}/${n}`, b) }

test('sayfa düzeni: başlık, tirelenmiş paragraf, tablo, resim, iki sütun', () => {
  const d = PdfDocument.open(env.m, report)
  const a = layout(d, 0)
  expect(a.blocks.map((b) => b.kind)).toEqual(['para', 'para', 'para', 'table', 'image', 'para'])
  const [title, body, red, table] = a.blocks as [Para, Para, Para, Table]
  expect([title.level, textOf(title)]).toEqual([1, 'Yıllık Satış Özeti'])
  expect(textOf(body)).toBe('Bu yıl satışlar geçen yıla göre belirgin biçimde arttı ve bütün bölgelerde hedefin üstüne çıkıldı. Ayrıntılar aşağıdaki tabloda yer alıyor.')
  expect(red.spans[0].color).toBe('ff0000')
  expect(table.rows).toEqual([['Bölge', 'Adet', 'Tutar'], ['İç Anadolu', '1.250', '12.345,60'], ['Güney', '980', '9.100,00'], ['Doğu Karadeniz', '0042', '%18']])
  const b = layout(d, 1)
  expect(b.blocks.map((x) => x.kind)).toEqual(['para', 'para'])
  expect(textOf(b.blocks[0] as Para)).toMatch(/^Sol.*Sol.*5\. satırı buraya kadar uzuyor$/)
  d.close()
})

test('sayı tanıma', () => {
  expect(numberOf('1.234,56', true)).toMatchObject({ value: 1234.56 })
  expect(numberOf('(1.200)', true)?.value).toBe(-1200)
  expect(numberOf('%18', true)).toMatchObject({ value: 0.18, percent: true })
  expect(numberOf('1,234.5', false)?.value).toBe(1234.5)
  for (const s of ['0042', '12345678901', '1.23.4', '05.12.2026', '=1+1', '(5']) expect(numberOf(s, true)).toBeNull()
})

test('Word, Excel, PowerPoint, HTML, RTF ve düz yazı', async () => {
  const w = await run('docx'); keep('a.docx', w)
  const word = unzip(w)
  expect(word['word/document.xml']).toMatch(/Heading1/); expect(word['word/document.xml']).toContain('Kırmızı uyarı &amp; &lt;not&gt;')
  expect(word['word/document.xml'].match(/<w:tr>/g)).toHaveLength(4); expect(Object.keys(word)).toContain('word/media/i1.png')
  const x = await run('xlsx'); keep('a.xlsx', x)
  const sheet = unzip(x)['xl/worksheets/s1.xml']
  expect(sheet).toContain('<v>12345.6</v>'); expect(sheet).toContain('<v>1250</v>'); expect(sheet).toMatch(/inlineStr"><is><t[^>]*>0042/)
  const p = await run('pptx'); keep('a.pptx', p)
  expect(Object.keys(unzip(p)).filter((n) => /slides\/s\d/.test(n))).toHaveLength(2)
  const h = Buffer.from(await run('html')).toString(); keep('a.html', Buffer.from(h))
  expect(h).toContain('<title>Özet &lt;1&gt;</title>'); expect(h).toContain('<h1>Yıllık Satış Özeti</h1>'); expect(h).toContain('<td>İç Anadolu</td>')
  const r = await run('rtf'); keep('a.rtf', r)
  expect(Buffer.from(r).toString('latin1')).toContain('Y\\u305?ll\\u305?k')
  expect(Buffer.from(await run('txt')).toString()).toContain('Güney\t980\t9.100,00')
  await expect(exportText(env, await (async () => { const d = await PDFDocument.create(); d.addPage(); return d.save() })(), '', [0], 'txt', { title: '', comma: true })).rejects.toThrow(/OCR/)
})

test('görüntü biçimleri ve resim ayıklama', async () => {
  const src = await makePdf()
  const [a, b] = await exportImages(env, src, '', [0, 2], 'png', 72, 'x')
  expect([a.name, b.name]).toEqual(['x-1.png', 'x-3.png'])
  expect(Buffer.from(a.bytes).readUInt32BE(16)).toBe(595)
  const [t] = await exportImages(env, src, '', [0, 1], 'tiff', 72, 'x'); keep('x.tif', t.bytes)
  const ifds = UTIF.decode(Buffer.from(t.bytes))
  expect(ifds).toHaveLength(2)
  UTIF.decodeImage(Buffer.from(t.bytes), ifds[1])
  const d = PdfDocument.open(env.m, src); const want = d.render(1, 1, true).data; d.close()
  expect(Buffer.from(UTIF.toRGBA8(ifds[1])).equals(Buffer.from(want))).toBe(true)
  const [e] = await exportImages(env, src, '', [0], 'eps', 72, 'x'); keep('x.eps', e.bytes)
  expect(Buffer.from(e.bytes).toString('latin1')).toMatch(/^%!PS-Adobe-3\.0 EPSF-3\.0\n%%BoundingBox: 0 0 595 842/)
  const [img, ...rest] = await extractImages(env, report, '', 'r')
  expect(rest).toEqual([])
  expect([Buffer.from(img.bytes).readUInt32BE(16), Buffer.from(img.bytes).readUInt32BE(20)]).toEqual([20, 7])
})
