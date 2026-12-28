import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, expect, test } from 'vitest'
import { newDocument } from '../src/engine/appearance'
import { whiten } from '../src/engine/content'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { imagesToPdf, type Env } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { ocr, textless } from '../src/worker/tarama'
import { overlay } from '../src/worker/overlay'
import { degrees } from '@cantoo/pdf-lib'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
/** Türkçe metni görüntüye çevirip taranmış gibi tek resimlik bir PDF yapar. */
async function scan(tilt = 0): Promise<Uint8Array> {
  const { doc, font } = await newDocument(false)
  const p = doc.addPage([595, 842])
  ;['Sayın Müşterimiz,', 'Şubat ayı faturanız ektedir. Ödeme için teşekkür ederiz.', 'Güneşli bir günde çığ düşmez.', 'Toplam tutar: 1.250,75 TL', 'İstanbul, 24 Aralık 2026'].forEach((t, i) => p.drawText(t, { x: 70 + i * 32 * Math.sin((tilt * Math.PI) / 180), y: 700 - i * 32, size: 14, font, rotate: degrees(tilt) }))
  const d = PdfDocument.open(env.m, await doc.save())
  const b = d.render(0, 200 / 72); d.close()
  return imagesToPdf(env, [png(b.width, b.height, b.data)], 'fit')
}
async function recognise(src: Uint8Array): Promise<{ d: PdfDocument; angle: number }> {
  const [r] = await ocr(env, src, '', [0], 'tur+eng', true)
  const d = PdfDocument.open(env.m, src)
  if (r.angle) d.edit({ type: 'straighten', page: 0, angle: r.angle })
  const { width: w, height: h } = d.info().pages[0]
  d.edit({ type: 'overlay', tag: 'ocr', under: false, pdf: await overlay([{ w, h, items: r.items }]), pages: [{ page: 0, source: 0 }] })
  return { d, angle: r.angle }
}

test('Türkçe taranmış sayfa tanınır; görünmez yazı aranır ve görüntüyü değiştirmez', async () => {
  const src = await scan()
  expect(await textless(env, src, '', [0])).toEqual([0])
  const { d, angle } = await recognise(src)
  expect(angle).toBe(0)
  const text = d.text(0).map((t) => t.text).join(' ').replace(/\s+/g, ' ')
  for (const s of ['Sayın Müşterimiz', 'Şubat ayı faturanız ektedir', 'Güneşli bir günde çığ düşmez', '1.250,75 TL', 'İstanbul, 24 Aralık 2026']) expect(text).toContain(s)
  const [hit] = d.search('Aralık')
  const k = d.info().pages[0].width / 595
  expect(hit.rects[0].y / k).toBeGreaterThan(842 - 572 - 20); expect(hit.rects[0].y / k).toBeLessThan(842 - 572)
  const before = PdfDocument.open(env.m, src)
  const [a, b] = [before.render(0, 1).data, d.render(0, 1).data]
  expect(a.reduce((s, v, i) => s + (Math.abs(v - b[i]) > 8 ? 1 : 0), 0)).toBe(0)
  before.close(); d.close()
}, 60_000)

test('eğri taranmış sayfa düzeltilir', async () => {
  const src = await scan(3)
  const { d, angle } = await recognise(src)
  expect(Math.abs(angle)).toBeCloseTo(3, 0)
  const text = d.text(0).map((t) => t.text).join(' ').replace(/\s+/g, ' ')
  expect(text).toContain('Güneşli bir günde çığ düşmez')
  // Düzeltilen satır yatay olmalı: ilk ve son sözcüğün üst kenarı aynı hizada.
  const [x] = d.search('Şubat'); const [y] = d.search('ederiz')
  expect(Math.abs(x.rects[0].y - y.rects[0].y)).toBeLessThan(6)
  const [again] = await ocr(env, d.save(false), '', [0], 'tur', true)
  expect(again.angle).toBe(0)
  d.close()
}, 60_000)

test('gölgeli zemin beyazlar, yazı koyu kalır', () => {
  const [w, h] = [200, 100]
  const px = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) { const v = 170 + ((i % w) / w) * 60; const ink = i % w > 95 && i % w < 99; px.set(ink ? [30, 30, 30, 255] : [v, v, v - 20, 255], i * 4) }
  whiten(px, w, h, 'bw')
  expect([px[0], px[(50 * w + 190) * 4], px[(50 * w + 97) * 4]]).toEqual([255, 255, 0])
})
