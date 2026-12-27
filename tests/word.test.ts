import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { inflateRawSync } from 'node:zlib'
import { degrees, rgb, type PDFFont, type PDFPage } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { loadPdfium } from '../src/engine/pdf-document'
import { exportText } from '../src/worker/export'
import type { Env } from '../src/worker/jobs'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })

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
type Put = (t: string, x: number, y: number, size?: number, color?: ReturnType<typeof rgb>) => void
async function word(...draw: ((put: Put, p: PDFPage, font: PDFFont) => void)[]): Promise<{ xml: string; files: Record<string, string>; paras: string[] }> {
  const { doc, font } = await newDocument(false)
  for (const f of draw) { const p = doc.addPage([595, 842]); f((t, x, y, size = 11, color = rgb(0, 0, 0)) => p.drawText(t, { x, y: 842 - y, size, font, color }), p, font) }
  const files = unzip(await exportText(env, await doc.save(), '', draw.map((_, i) => i), 'docx', { title: 'x', comma: true }))
  const xml = files['word/document.xml']
  return { xml, files, paras: xml.split('</w:p>').map((q) => [...q.matchAll(/<w:t [^>]*>([^<]*)</g)].map((m) => m[1]).join('')).filter(Boolean) }
}
/** Verilen genişliğe sığacak kadar sözcükten satırlar kurar. */
function lines(font: PDFFont, tag: string, count: number, width: number, size = 11): string[] {
  const out: string[] = []; let n = 0
  while (out.length < count) { let s = `${tag}${n++}`; while (font.widthOfTextAtSize(`${s} ${tag}${n}`, size) <= width) s += ` ${tag}${n++}`; out.push(s) }
  return out
}

test('paragraf tek parça kalır ve sayfadan sayfaya sürer; sayfa numarası altbilgide alandır', async () => {
  const page = (tag: string, no: number, end = false) => (put: Put, _: PDFPage, font: PDFFont): void => {
    lines(font, tag, end ? 6 : 44, 451).forEach((t, i) => put(t, 72, 80 + i * 16)); put(String(no), 295, 805)
  }
  const { paras, files, xml } = await word(page('bir', 1), page('iki', 2), page('son', 3, true))
  expect(paras).toHaveLength(1)
  expect(paras[0]).toMatch(/^bir0 .* iki0 .* son\d+$/)
  expect(files['word/footer1.xml']).toContain('PAGE')
  expect(xml).not.toContain('pageBreakBefore')
})

test('içindekiler satırı noktalı sekme olur', async () => {
  const { xml, paras } = await word((put, _, font) => {
    ['Giriş', 'Yöntem', 'Sonuç'].forEach((t, i) => { let s = t + ' '; while (font.widthOfTextAtSize(s + '. 12', 11) < 440) s += '.'; put(`${s} ${i + 3}`, 72, 100 + i * 18) })
  })
  expect(xml.match(/w:leader="dot"/g)).toHaveLength(3)
  expect(paras).toEqual(['Giriş3', 'Yöntem4', 'Sonuç5'])
})

test('çizgili tablo birleşik hücresi ve çizgi rengiyle kalır', async () => {
  const { xml } = await word((put, p) => {
    const line = (x0: number, y0: number, x1: number, y1: number): void => p.drawLine({ start: { x: x0, y: 842 - y0 }, end: { x: x1, y: 842 - y1 }, thickness: 0.7, color: rgb(0.8, 0.8, 0.8) })
    for (const y of [100, 125, 150, 175]) line(72, y, 472, y)
    for (const x of [72, 472]) line(x, 100, x, 175)
    line(272, 125, 272, 175)
    put('Ortak başlık', 80, 117); put('Ad', 80, 142); put('Soyad', 280, 142); put('Ali', 80, 167); put('Veli', 280, 167)
  })
  expect(xml.match(/<w:tr>/g)).toHaveLength(3)
  expect(xml).toContain('<w:gridSpan w:val="2"/>')
  expect(xml).toContain('w:color="cccccc"')
})

test('yan yana bölümler ayrı kalır, kenar çubuğu sayfanın arkasına konur', async () => {
  const { xml, paras } = await word((put, p, font) => {
    p.drawRectangle({ x: 0, y: 0, width: 180, height: 842, color: rgb(0.17, 0.24, 0.31) })
    ;['İletişim', 'Telefon', 'Adres', 'Diller', 'Ehliyet'].forEach((t, i) => put(t, 20, 90 + i * 41, 10, rgb(1, 1, 1)))
    lines(font, 'metin', 14, 340).forEach((t, i) => put(t, 210, 84 + i * 16))
  })
  expect(xml).toContain('behindDoc="1"')
  expect(paras).toHaveLength(6)
  expect(paras.at(-1)).toMatch(/^metin0 metin1 /)
  // Koyu zemindeki beyaz yazı beyaz kalır.
  expect(xml).toContain('<w:color w:val="ffffff"/>')
})

test('çapraz filigran metne karışmaz ama belgede durur', async () => {
  const { xml, files, paras } = await word((put, p, font) => {
    p.drawText('TASLAK', { x: 150, y: 250, size: 110, font, rotate: degrees(50), color: rgb(0.8, 0.8, 0.8) })
    lines(font, 'yazı', 12, 451).forEach((t, i) => put(t, 72, 200 + i * 16))
  })
  expect(paras).toHaveLength(1)
  expect(paras[0]).not.toMatch(/[TASLK]/)
  expect(xml).toContain('behindDoc="1"'); expect(Object.keys(files)).toContain('word/media/i1.png')
})

test('çizgilerle çizilmiş barkod resim olarak gelir', async () => {
  const { files } = await word((put, p) => {
    for (let i = 0; i < 60; i++) p.drawRectangle({ x: 300 + i * 2.6, y: 700, width: i % 3 ? 0.8 : 1.6, height: 40, color: rgb(0, 0, 0) })
    put('Belge numarası aşağıdadır', 72, 200); put('Son satır', 72, 230)
  })
  expect(Object.keys(files).filter((n) => n.startsWith('word/media/'))).toHaveLength(1)
})
