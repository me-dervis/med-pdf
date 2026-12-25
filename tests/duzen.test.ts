import { mkdir, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { degrees, PDFDocument, rgb, StandardFonts } from '@cantoo/pdf-lib'
import jsQR from 'jsqr'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { bars, code128 } from '../src/shared/barcode'
import { formatNumber, parseCalc, toNumber } from '../src/shared/calc'
import type { Edit } from '../src/shared/types'
import { formValues } from '../src/worker/fdf'
import { addField, removeField, type NewField } from '../src/worker/forms'
import type { Env } from '../src/worker/jobs'
import { png } from '../src/worker/layout'
import { overlay } from '../src/worker/overlay'
import { makePdf, PNG } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined }; await mkdir('test-results', { recursive: true }) })
const open = (b: Uint8Array): PdfDocument => PdfDocument.open(env.m, b)
async function after(b: Uint8Array, ...edits: Edit[]): Promise<PdfDocument> {
  const d = open(b)
  for (const e of edits) await d.edit(e)
  const out = d.save(false)
  d.close()
  return open(out)
}
const words = (d: PdfDocument, i = 0): string => d.text(i).map((t) => t.text).join(' ').replace(/\s+/g, ' ').trim()
const shot = async (d: PdfDocument, name: string): Promise<void> => { const b = d.render(0, 1.5); await writeFile(`test-results/${name}.png`, png(b.width, b.height, b.data)) }

test('hesap kalıpları: bilinenler okunur, bilinmeyen betik çalıştırılmaz', () => {
  const v: Record<string, string> = { a: '1.234,50', b: '2', c: '', 'x.y': '10' }
  const run = (s: string): number | undefined => parseCalc(s)?.run((n) => v[n] ?? '')
  expect(run('AFSimple_Calculate("SUM", new Array ("a", "b", "c"));')).toBe(1236.5)
  expect(run('AFSimple_Calculate("PRD", "b, x.y")')).toBe(20)
  expect(run('AFSimple_Calculate("AVG", ["b","x.y"])')).toBe(6)
  expect(run('/** BVCALC b*2 EVCALC **/ event.value = AFMakeNumber(getField("b").value) * (3 + 1) - 1/2')).toBe(7.5)
  expect(run('var kdv = 0.2; var t = this.getField("x.y").value;\nevent.value = t + t * kdv;')).toBe(12)
  expect(run('event.value = this.getField("b").value / this.getField("c").value')).toBe(0)
  for (const bad of ['app.alert(1)', 'event.value = eval("1")', 'event.value = 1; app.launchURL("http://x")', 'while(1){}', 'event.value = a.b.c', '', 'event.value = this.getField("a").value > 3 ? 1 : 2']) expect(parseCalc(bad), bad).toBeNull()
  expect([toNumber('1,234.56'), toNumber('1.234,56 TL'), toNumber('12,5'), toNumber('(3)'), toNumber('1.234.567'), toNumber('abc')]).toEqual([1234.56, 1234.56, 12.5, -3, 1234567, 0])
  expect(formatNumber(1234567.891, 'AFNumber_Format(2, 2, 0, 0, " \\u20ba", false);')).toBe('1.234.567,89 ₺')
  expect(formatNumber(-0.125, 'AFPercent_Format(1, 0)')).toBe('-12.5%')
})

const base: NewField = { kind: 'text', name: '', label: '', options: [], value: '', required: false, readOnly: false, multiline: false, max: 0, size: 0, align: 'left', calc: '', of: [], digits: 2 }
test('form alanları eklenir, hesap zinciri kendiliğinden yenilenir, alan silinir', async () => {
  let b = await makePdf({ pages: ['Teklif'] })
  const add = async (y: number, f: Partial<NewField>, x = 60, w = 140): Promise<void> => { b = await addField(env, b, 0, { x, y, w, h: 24 }, { ...base, ...f }) }
  await add(120, { name: 'fiyat', label: 'Birim fiyat', required: true, align: 'right' })
  await add(150, { name: 'adet', align: 'right' })
  await add(210, { name: 'genel', calc: 'SUM', of: ['fiyat'], align: 'right' })
  await add(180, { name: 'ara', calc: 'PRD', of: ['fiyat', 'adet'], align: 'right' })
  await add(240, { name: 'kdvli', calc: 'SUM', of: ['ara', 'genel'], align: 'right' })
  await add(270, { name: 'il', kind: 'combo', options: ['Ankara', 'Iğdır'], value: 'Iğdır' })
  await add(300, { name: 'odeme', kind: 'radio', value: 'nakit' }, 60, 24)
  await add(300, { name: 'odeme', kind: 'radio', value: 'kart' }, 100, 24)
  await add(330, { name: 'onay', kind: 'checkbox', value: 'evet' }, 60, 24)
  await expect(add(360, { name: 'adet' })).rejects.toThrow(/zaten var/)
  await expect(add(360, { name: 'odeme', kind: 'radio', value: 'kart' })).rejects.toThrow(/zaten bu değeri/)
  await expect(add(360, { name: 't', calc: 'SUM', of: ['yok'] })).rejects.toThrow(/formda yok: yok/)
  let d = open(b)
  const get = async (n: string) => (await d.marks(0)).fields.find((f) => f.name === n)!
  const f = await get('fiyat')
  expect(f).toMatchObject({ label: 'Birim fiyat', required: true, kind: 'text' })
  for (const [k, v] of Object.entries({ x: 60, y: 120, w: 140, h: 24 })) expect(Math.abs(f.rect[k as 'x'] - v)).toBeLessThan(1.5)
  expect([(await get('il')).value, (await get('onay')).checked, (await get('ara')).calculated]).toEqual(['Iğdır', true, false])
  await d.edit({ type: 'field', page: 0, index: f.index, value: '1.500,50' })
  await d.edit({ type: 'field', page: 0, index: (await get('adet')).index, value: '3' })
  expect([(await get('ara')).value, (await get('genel')).value, (await get('kdvli')).value]).toEqual(['4501.5', '1500.5', '6002'])
  await expect(async () => d.edit({ type: 'field', page: 0, index: (await get('ara')).index, value: '1' })).rejects.toThrow(/salt okunur/)
  await shot(d, 'form-tasarim')
  // Sağa hizalı tutar, kutunun sağ yarısında durur.
  const r = d.render(0, 2)
  const inked = (x0: number, x1: number): boolean => { for (let y = 370; y < 398; y++) for (let x = x0; x < x1; x++) if (r.data[(y * r.width + x) * 4] < 60) return true; return false }
  expect([inked(126, 240), inked(300, 396)]).toEqual([false, true])
  b = d.save(false)
  d.close()
  b = await removeField(env, b, 'kdvli')
  expect((await formValues(env, b)).map((x) => x.name).sort()).toEqual(['adet', 'ara', 'fiyat', 'genel', 'il', 'odeme', 'onay'])
  d = open(b)
  expect((await d.marks(0)).fields.some((x) => x.name === 'kdvli')).toBe(false)
  d.close()
})
test.each([90, 180, 270])('döndürülmüş (%i) sayfada alan çizilen yere gelir', async (turn) => {
  const p = await PDFDocument.create()
  p.addPage([500, 700]).setRotation(degrees(turn))
  const d = open(await addField(env, await p.save(), 0, { x: 40, y: 90, w: 160, h: 30 }, { ...base, name: 'a', value: 'Düz' }))
  const [f] = (await d.marks(0)).fields
  await shot(d, `alan-${turn}`)
  for (const [k, v] of Object.entries({ x: 40, y: 90, w: 160, h: 30 })) expect(Math.abs(f.rect[k as 'x'] - v), k).toBeLessThan(2)
  d.close()
})

async function sheet(): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const [f, bold] = [await p.embedFont(StandardFonts.Helvetica), await p.embedFont(StandardFonts.HelveticaBold)]
  const page = p.addPage([400, 400])
  page.drawText('Toplam tutar 100', { x: 40, y: 340, size: 14, font: f, color: rgb(0.8, 0, 0) })
  page.drawText('Sag sutun', { x: 280, y: 340, size: 14, font: f })
  page.drawText('Baslik', { x: 40, y: 300, size: 20, font: bold })
  page.drawText('Kalan satir', { x: 40, y: 260, size: 14, font: f })
  page.drawImage(await p.embedPng(PNG), { x: 40, y: 40, width: 80, height: 60 })
  return p.save()
}
test('satır: bilgisi okunur, yazı değişir, sütun ve öteki satırlar kalır; Türkçe harf, silme', async () => {
  const b = await sheet()
  let d = open(b)
  const l = d.lineAt(0, 100, 55)!
  expect(l).toMatchObject({ text: 'Toplam tutar 100', size: 14, color: [204, 0, 0], bold: false })
  expect(d.lineAt(0, 60, 92)).toMatchObject({ text: 'Baslik', bold: true })
  expect(d.lineAt(0, 200, 200)).toBeNull()
  d.close()
  const at = { type: 'replaceText' as const, page: 0, size: 14, color: l.color, fit: false }
  d = await after(b, { ...at, x: 100, y: 55, text: 'Toplam 100 tutar' }, { ...at, x: 60, y: 92, size: 20, color: [0, 0, 0], text: 'Başlık: ğüşiöçİĞ' }, { ...at, x: 60, y: 135, text: '' })
  expect(words(d)).toBe('Toplam 100 tutar Sag sutun Başlık: ğüşiöçİĞ')
  const again = d.lineAt(0, 60, 92)!
  expect(again).toMatchObject({ text: 'Başlık: ğüşiöçİĞ', size: 20, bold: true })
  await shot(d, 'yazi-degistir')
  // Sığdırma: uzun yazı eski genişliği aşmaz.
  await d.edit({ ...at, x: 60, y: 92, size: 20, text: 'Çok daha uzun bir başlık yazısı buraya', fit: true })
  expect(d.lineAt(0, 60, 92)!.rect.w).toBeLessThan(again.rect.w * 1.03)
  await expect(async () => d.edit({ ...at, x: 60, y: 92, text: '漢' })).rejects.toThrow(/yazılamıyor/)
  d.close()
})
test('resim silinir, nesne taşınır; boş yerde açıklama verilir', async () => {
  const b = await sheet()
  const dark = (d: PdfDocument, x: number, y: number, w: number, h: number): number => { const r = d.render(0, 1); let n = 0; for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { const o = (j * r.width + i) * 4; if (r.data[o] + r.data[o + 1] + r.data[o + 2] < 720) n++ } return n }
  let d = open(b)
  const before = dark(d, 40, 300, 80, 60)
  expect(before).toBeGreaterThan(100)
  d.close()
  d = await after(b, { type: 'moveAt', page: 0, x: 80, y: 330, dx: 100, dy: -50, scale: 1, angle: 0 })
  expect(dark(d, 40, 300, 80, 60)).toBe(0)
  expect(Math.abs(dark(d, 140, 250, 80, 60) - before)).toBeLessThan(before * 0.1 + 5)
  await d.edit({ type: 'removeAt', page: 0, x: 180, y: 280, only: 'image' })
  expect(dark(d, 140, 250, 80, 60)).toBe(0)
  await expect(async () => d.edit({ type: 'removeAt', page: 0, x: 60, y: 55, only: 'image' })).rejects.toThrow(/resim yok/)
  d.close()
})

test('barkod: Code 128 denetim hanesi, karekod alana sığar', async () => {
  const w = code128('123456')
  expect(w.length).toBe(5 * 6 + 7) // başlangıç, üç çift, denetim, bitiş
  expect(() => code128('ışık')).toThrow(/Türkçe/)
  const area = { x: 100, y: 100, w: 200, h: 200 }
  for (const k of ['qr', 'code128'] as const) for (const r of bars(k, 'https://ornek.com/a?b=1', area)) { expect(r.x).toBeGreaterThanOrEqual(100); expect(r.x + r.w).toBeLessThanOrEqual(300.01); expect(r.y + r.h).toBeLessThanOrEqual(301) }
  const items = [...bars('qr', 'Merhaba ğüşı', area), ...bars('code128', 'MED-PDF 128', { x: 100, y: 340, w: 300, h: 80 })].map((rect) => ({ kind: 'box' as const, rect, color: [0, 0, 0] as [number, number, number] }))
  const d = open(await overlay([{ w: 500, h: 500, items }]))
  const b = d.render(0, 3)
  expect(jsQR(new Uint8ClampedArray(b.data), b.width, b.height)?.data).toBe('Merhaba ğüşı')
  await writeFile('test-results/barkod.png', png(b.width, b.height, b.data))
  d.close()
})
