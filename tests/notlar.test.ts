import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { degrees, PDFBool, PDFDocument, PDFName, rgb, StandardFonts } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import type { Bitmap, Edit, Field, NewNote, Rect } from '../src/shared/types'
import { makePdf } from './fixtures'

let m: WrappedPdfiumModule
beforeAll(async () => { m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))) })
const open = (b: Uint8Array, pw?: string): PdfDocument => PdfDocument.open(m, b, pw)
const TR = 'Ağrı İŞ ğüşıöç ĞÜŞİÖÇ'
/** Dikdörtgen içinde koşulu sağlayan nokta sayısı. */
const count = (b: Bitmap, r: Rect, ok: (r: number, g: number, b: number) => boolean): number => {
  let n = 0
  for (let y = Math.max(0, Math.round(r.y)); y < Math.min(b.height, r.y + r.h); y++) for (let x = Math.max(0, Math.round(r.x)); x < Math.min(b.width, r.x + r.w); x++) {
    const i = (y * b.width + x) * 4
    if (ok(b.data[i], b.data[i + 1], b.data[i + 2])) n++
  }
  return n
}
const dark = (r: number, g: number, b: number): boolean => r + g + b < 250
const reopen = (d: PdfDocument, incremental = true, pw?: string): PdfDocument => { const b = d.save(incremental); d.close(); return open(b, pw) }

for (const rotate of [0, 90, 180, 270]) test(`notlar eklenir, görünür ve yeniden açılınca okunur (${rotate} derece)`, async () => {
  let d = open(await makePdf({ rotate }))
  const word = d.search('Birinci')[0].rects[0]
  const notes: NewNote[] = [
    { page: 0, kind: 'highlight', color: [255, 213, 0], rects: [word] },
    { page: 0, kind: 'ink', color: [0, 0, 220], width: 3, strokes: [[[300, 300], [350, 340], [400, 300]], [[300, 350], [400, 350]]] },
    { page: 0, kind: 'comment', color: [255, 213, 0], x: 250, y: 400, text: TR },
    { page: 0, kind: 'text', color: [200, 0, 0], x: 250, y: 440, width: 200, size: 14, text: TR },
    { page: 0, kind: 'stamp', color: [180, 30, 30], x: 250, y: 500, text: 'GİZLİ\n24.12.2026' }
  ]
  await d.edit({ type: 'notes', notes })
  d = reopen(d)
  const got = (await d.marks(0)).notes
  expect(got.map((n) => n.kind)).toEqual(['highlight', 'ink', 'comment', 'text', 'stamp'])
  expect(got[2].text).toBe(TR)
  expect(got[3]).toMatchObject({ text: TR, editable: true, movable: true })
  for (const [i, x, y] of [[2, 250, 400], [3, 250, 440], [4, 250, 500]]) { expect(got[i].rect.x).toBeCloseTo(x, 0); expect(got[i].rect.y).toBeCloseTo(y, 0) }
  expect(got[3].rect.w).toBeGreaterThan(got[3].rect.h * 3) // okuyana göre yatay
  const img = d.render(0, 1)
  const yellow = (r: number, g: number, b: number): boolean => r > 230 && g > 180 && b < 90
  expect(count(img, word, yellow)).toBeGreaterThan(word.w * word.h * 0.4)
  expect(count(img, word, dark)).toBeGreaterThan(20) // yazı vurgunun altında kaybolmaz
  expect(count(img, { x: 295, y: 295, w: 110, h: 60 }, (r, g, b) => b > 150 && r < 90 && g < 90)).toBeGreaterThan(300)
  const red = (r: number, g: number, b: number): boolean => r > 140 && g < 110 && b < 110
  expect(count(img, got[3].rect, red)).toBeGreaterThan(150)
  expect(count(img, got[4].rect, red)).toBeGreaterThan(400)
  d.close()
})

test('metin kutusunda Türkçe harflerin hepsi çizilir, yazılamayan karakter söylenir', async () => {
  const d = open(await makePdf())
  const box = async (text: string): Promise<number> => {
    await d.edit({ type: 'notes', notes: [{ page: 1, kind: 'text', color: [0, 0, 0], x: 100, y: 400, width: 300, size: 30, text }] })
    const n = (await d.marks(1)).notes.at(-1)!
    const ink = count(d.render(1, 1), n.rect, dark)
    await d.edit({ type: 'noteDelete', page: 1, index: n.index })
    return ink
  }
  for (const c of 'ğĞşŞıİçÇöÖüÜ₺') expect(await box(c), c).toBeGreaterThan(15)
  expect(await box('ğ')).toBeGreaterThan(await box('g'))
  await expect(Promise.resolve(d.edit({ type: 'notes', notes: [{ page: 1, kind: 'text', color: [0, 0, 0], x: 1, y: 1, width: 99, size: 12, text: '漢' }] }))).rejects.toThrow('Şu karakterler henüz yazılamıyor: 漢')
  expect((await d.marks(1)).notes).toEqual([])
  d.close()
})

test('not değiştirilir, taşınır ve silinir; uzun yazı alt satıra geçer', async () => {
  let d = open(await makePdf())
  await d.edit({ type: 'notes', notes: [
    { page: 0, kind: 'text', color: [0, 0, 200], x: 100, y: 300, width: 200, size: 12, text: 'kısa' },
    { page: 0, kind: 'comment', color: [255, 213, 0], x: 50, y: 50, text: 'ilk' }] })
  const before = (await d.marks(0)).notes[0].rect
  await d.edit({ type: 'noteText', page: 0, index: 0, text: 'Bu yazı kutuya sığmayacak kadar uzun olduğu için birkaç satıra bölünmeli.\nYeni satır' })
  await d.edit({ type: 'noteText', page: 0, index: 1, text: 'ikinci' })
  let [text, comment] = (await d.marks(0)).notes
  expect(text.rect.h).toBeGreaterThan(before.h * 2)
  expect(comment.text).toBe('ikinci')
  await d.edit({ type: 'noteMove', page: 0, index: 0, x: 200, y: 500 })
  d = reopen(d)
  const moved = (await d.marks(0)).notes[0]
  expect([moved.rect.x, moved.rect.y, moved.rect.w, moved.rect.h].map(Math.round)).toEqual([200, 500, text.rect.w, text.rect.h].map(Math.round))
  const img = d.render(0, 1)
  expect(count(img, text.rect, (r, g, b) => b > 120 && r < 120 && g < 120)).toBe(0)
  expect(count(img, moved.rect, (r, g, b) => b > 120 && r < 120 && g < 120)).toBeGreaterThan(150)
  await d.edit({ type: 'noteDelete', page: 0, index: 0 })
  d = reopen(d, false)
  expect((await d.marks(0)).notes.map((n) => n.kind)).toEqual(['comment'])
  d.close()
})

test('not silinince açılır penceresi ve yanıtları da gider', async () => {
  const p = await PDFDocument.load(await makePdf())
  const c = p.context
  const main = c.nextRef(), popup = c.nextRef(), reply = c.nextRef(), other = c.nextRef()
  c.assign(main, c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Popup: popup }))
  c.assign(popup, c.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [40, 10, 90, 60], Parent: main }))
  c.assign(reply, c.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], IRT: main }))
  c.assign(other, c.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 130, 130] }))
  p.getPage(0).node.set(PDFName.of('Annots'), c.obj([other, main, popup, reply]))
  const d = open(await p.save({ useObjectStreams: false }))
  expect((await d.marks(0)).notes.map((n) => n.kind)).toEqual(['shape', 'comment', 'comment'])
  await d.edit({ type: 'noteDelete', page: 0, index: 1 })
  expect((await d.marks(0)).notes.map((n) => n.kind)).toEqual(['shape'])
  const saved = await PDFDocument.load(d.save(false))
  expect(saved.getPage(0).node.Annots()!.size()).toBe(1)
  d.close()
})

async function form(rotate = 0): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const font = await p.embedFont(StandardFonts.Helvetica)
  const one = p.addPage([500, 500]), two = p.addPage([500, 500])
  if (rotate) one.setRotation(degrees(rotate))
  const f = p.getForm()
  const look = { borderColor: rgb(0, 0.5, 0), backgroundColor: rgb(0.9, 0.95, 1), borderWidth: 2, font, rotate: degrees(rotate) }
  // Döndürülmüş sayfada alanlar da okuyana düz görünecek biçimde yerleşir.
  const at = (x: number, y: number): { x: number; y: number } => rotate ? { x: 500 - y, y: x } : { x, y }
  const name = f.createTextField('ad'); name.addToPage(one, { ...at(50, 400), width: 200, height: 24, ...look }); name.addToPage(two, { x: 50, y: 400, width: 200, height: 24, ...look })
  const memo = f.createTextField('aciklama'); memo.enableMultiline(); memo.addToPage(one, { ...at(50, 300), width: 200, height: 80, ...look }); memo.setFontSize(12)
  const code = f.createTextField('kod'); code.setMaxLength(6); code.enableCombing(); code.addToPage(one, { ...at(50, 260), width: 120, height: 24, ...look })
  const lock = f.createTextField('kilitli'); lock.setText('sabit'); lock.enableReadOnly(); lock.addToPage(one, { ...at(50, 220), width: 120, height: 24, ...look })
  f.createCheckBox('onay').addToPage(one, { ...at(300, 400), width: 20, height: 20 })
  const r = f.createRadioGroup('odeme'); r.addOptionToPage('nakit', one, { ...at(300, 360), width: 20, height: 20 }); r.addOptionToPage('kart', one, { ...at(340, 360), width: 20, height: 20 })
  const c = f.createDropdown('il'); c.addOptions(['Ankara', 'Iğdır', 'Şırnak'].map((x) => x.normalize())); c.addToPage(one, { ...at(300, 300), width: 120, height: 24, ...look })
  const l = f.createOptionList('ilce'); l.addOptions(['Çankaya', 'Üsküdar']); l.addToPage(one, { ...at(300, 200), width: 120, height: 60, ...look })
  f.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.False)
  return p.save({ useObjectStreams: false, updateFieldAppearances: false })
}
const by = async (d: PdfDocument, label: string, page = 0): Promise<Field[]> => (await d.marks(page)).fields.filter((f) => f.label === label)
const set = (d: PdfDocument, f: Field, value: string | boolean): Promise<void> => Promise.resolve(d.edit({ type: 'field', page: 0, index: f.index, value } as Edit))

for (const rotate of [0, 90]) test(`form doldurulur: değer saklanır, Türkçe yazı görünür (${rotate} derece)`, async () => {
  let d = open(await form(rotate))
  const empty = d.render(0, 1)
  await set(d, (await by(d, 'ad'))[0], TR)
  await set(d, (await by(d, 'aciklama'))[0], 'Birinci satır\nİkinci satır')
  await set(d, (await by(d, 'kod'))[0], 'ŞĞ1234')
  await set(d, (await by(d, 'il'))[0], 'Şırnak')
  await set(d, (await by(d, 'ilce'))[0], 'Üsküdar')
  await set(d, (await by(d, 'onay'))[0], true)
  await set(d, (await by(d, 'odeme'))[0], true)
  await set(d, (await by(d, 'odeme'))[1], true)
  d = reopen(d)
  expect((await by(d, 'ad'))[0].value).toBe(TR)
  expect((await by(d, 'aciklama'))[0]).toMatchObject({ value: 'Birinci satır\nİkinci satır', multiline: true })
  expect((await by(d, 'kod'))[0]).toMatchObject({ value: 'ŞĞ1234', maxLength: 6 })
  expect((await by(d, 'il'))[0].value).toBe('Şırnak')
  expect((await by(d, 'ilce'))[0].value).toBe('Üsküdar')
  expect((await by(d, 'onay'))[0].checked).toBe(true)
  expect((await by(d, 'odeme')).map((x) => x.checked)).toEqual([false, true])
  const img = d.render(0, 1)
  for (const n of ['ad', 'aciklama', 'kod', 'il', 'onay']) { const { rect } = (await by(d, n))[0]; expect(count(img, rect, dark) - count(empty, rect, dark), n).toBeGreaterThan(25) }
  const { rect } = (await by(d, 'ad'))[0]
  expect(count(img, rect, (r, g, b) => r < 60 && g > 90 && g < 170 && b < 60), 'kenarlık').toBeGreaterThan(300)
  expect(count(img, rect, (r, g, b) => r > 220 && r < 240 && g > 235 && b > 250), 'zemin').toBeGreaterThan(1500)
  expect(count(img, (await by(d, 'ilce'))[0].rect, (r, g, b) => Math.abs(r - 153) < 4 && Math.abs(g - 194) < 4 && Math.abs(b - 217) < 4), 'seçili satır').toBeGreaterThan(500)
  if (!rotate) { // aynı alanın ikinci sayfadaki kopyası da dolar
    expect((await by(d, 'ad', 1))[0].value).toBe(TR)
    expect(count(d.render(1, 1), (await by(d, 'ad', 1))[0].rect, dark)).toBeGreaterThan(150)
  }
  // Bağımsız okuyucu
  const saved = (await PDFDocument.load(d.save(false))).getForm()
  expect(saved.getTextField('ad').getText()).toBe(TR)
  expect(saved.getCheckBox('onay').isChecked()).toBe(true)
  expect(saved.getRadioGroup('odeme').getSelected()).toBe('kart')
  expect(saved.getDropdown('il').getSelected()).toEqual(['Şırnak'])
  d.close()
})

test('form kuralları: salt okunur, uzunluk ve liste dışı değer reddedilir; işaret kaldırılır', async () => {
  const d = open(await form())
  await expect(set(d, (await by(d, 'kilitli'))[0], 'x')).rejects.toThrow('salt okunur')
  await expect(set(d, (await by(d, 'kod'))[0], '1234567')).rejects.toThrow('en çok 6')
  await expect(set(d, (await by(d, 'il'))[0], 'Paris')).rejects.toThrow('listede yok')
  await set(d, (await by(d, 'onay'))[0], true)
  await set(d, (await by(d, 'onay'))[0], false)
  expect((await by(d, 'onay'))[0].checked).toBe(false)
  await set(d, (await by(d, 'ad'))[0], 'dolu')
  await set(d, (await by(d, 'ad'))[0], '')
  expect((await by(d, 'ad'))[0].value).toBe('')
  d.close()
})

test('parolalı belgede not ve form korunur', async () => {
  let d = open(await makePdf({ password: 'gizli' }), 'gizli')
  await d.edit({ type: 'notes', notes: [{ page: 0, kind: 'text', color: [0, 0, 0], x: 100, y: 300, width: 200, size: 12, text: TR }] })
  d = reopen(d, true, 'gizli')
  expect((await d.marks(0)).notes[0].text).toBe(TR)
  expect(count(d.render(0, 1), (await d.marks(0)).notes[0].rect, dark)).toBeGreaterThan(80)
  d.close()
})

test('harflerin sayfadaki yeri metinle birlikte verilir', async () => {
  const d = open(await makePdf({ pages: ['Vurgulanacak kelime  burada', 'iki'] }))
  const [run] = d.text(0)
  expect(run.edges).toHaveLength(run.text.length + 1)
  for (const word of ['kelime', 'burada']) {
    const [hit] = d.search(word)[0].rects
    const from = run.text.indexOf(word)
    expect(Math.abs(run.x + run.edges![from] - hit.x)).toBeLessThan(3)
    expect(Math.abs(run.x + run.edges![from + word.length] - hit.x - hit.w)).toBeLessThan(3)
  }
  d.close()
})

for (const rotate of [0, 90]) test(`şekiller çizildiği yerde görünür (${rotate} derece)`, async () => {
  let d = open(await makePdf({ rotate }))
  const base = { page: 0, color: [200, 0, 0] as [number, number, number], width: 3 }
  await d.edit({ type: 'notes', notes: [
    { ...base, kind: 'line', from: [250, 300], to: [350, 300] }, { ...base, kind: 'arrow', from: [250, 350], to: [350, 350] },
    { ...base, kind: 'rect', x: 250, y: 400, w: 100, h: 40 }, { ...base, kind: 'oval', x: 250, y: 460, w: 100, h: 40 }] })
  d = reopen(d)
  expect((await d.marks(0)).notes.map((n) => n.kind)).toEqual(['shape', 'shape', 'shape', 'shape'])
  const img = d.render(0, 1)
  const red = (x: number, y: number, w: number, h: number): number => count(img, { x, y, w, h }, (r, g, b) => r > 150 && g < 90 && b < 90)
  expect(red(255, 297, 90, 6)).toBeGreaterThan(150)
  for (const y of [400, 460]) { expect(red(250, y, 100, 40)).toBeGreaterThan(400); expect(red(285, y + 12, 30, 16)).toBe(0) }
  expect(red(251, 401, 6, 4)).toBeGreaterThan(8)
  expect(red(251, 461, 6, 4)).toBe(0) // ovalin köşesi boştur
  // Okun ucu her yönde bitiş noktasındadır.
  for (const to of [[350, 350], [250, 450], [150, 350], [250, 250], [320, 280]] as [number, number][]) {
    const b = open(await makePdf({ rotate }))
    await b.edit({ type: 'notes', notes: [{ ...base, kind: 'arrow', from: [250, 350], to }] })
    const shot = b.render(0, 1)
    const near = ([x, y]: number[]): number => count(shot, { x: x - 20, y: y - 20, w: 40, h: 40 }, (r, g, b) => r > 140 && g < 130 && b < 130)
    expect(near(to), String(to)).toBeGreaterThan(near([250, 350]) * 1.5)
    b.close()
  }
  d.close()
})

const RED: [number, number, number] = [200, 0, 0]
const isRed = (r: number, g: number, b: number): boolean => r > 140 && g < 130 && b < 130
for (const rotate of [0, 90, 180, 270]) test(`çok noktalı şekiller ve form işaretleri yerinde durur (${rotate} derece)`, async () => {
  let d = open(await makePdf({ rotate }))
  const base = { page: 0, color: RED }
  await d.edit({ type: 'notes', notes: [
    { ...base, kind: 'polygon', width: 2, points: [[250, 300], [310, 300], [280, 350]] },
    { ...base, kind: 'cloud', width: 2, points: [[250, 380], [350, 380], [350, 440], [250, 440]] },
    { ...base, kind: 'polyline', width: 2, points: [[350, 300], [380, 350], [410, 300]] },
    { ...base, kind: 'cross', x: 250, y: 470, size: 20 }, { ...base, kind: 'check', x: 290, y: 470, size: 20 }, { ...base, kind: 'dot', x: 330, y: 470, size: 20 },
    { ...base, kind: 'ring', x: 250, y: 510, w: 100, h: 30, width: 2 }] })
  d = reopen(d)
  const list = (await d.marks(0)).notes
  expect(list.map((n) => n.kind)).toEqual(['shape', 'shape', 'shape', 'tick', 'tick', 'tick', 'tick'])
  expect(list[3].rect.x).toBeCloseTo(249, -1)
  const img = d.render(0, 1)
  const red = (x: number, y: number, w: number, h: number): number => count(img, { x, y, w, h }, isRed)
  expect(red(260, 298, 40, 4)).toBeGreaterThan(50) // çokgenin üst kenarı
  expect(red(275, 312, 10, 10)).toBe(0)
  expect(red(355, 298, 50, 4)).toBeLessThan(20) // bağlı çizgi kapanmaz
  expect(red(260, 370, 80, 9)).toBeGreaterThan(80) // bulut dışarı kabarır
  expect(red(265, 392, 70, 36)).toBe(0)
  expect(red(258, 478, 4, 4)).toBeGreaterThan(8) // çarpının ortası
  expect(red(336, 476, 8, 8)).toBeGreaterThan(55)
  expect(red(270, 509, 60, 4)).toBeGreaterThan(80)
  expect(red(270, 518, 60, 14)).toBe(0)
  await d.edit({ type: 'noteMove', page: 0, index: 4, x: 290, y: 560 })
  expect(count(d.render(0, 1), { x: 288, y: 558, w: 24, h: 24 }, isRed)).toBeGreaterThan(25)
  d.close()
})

for (const rotate of [0, 90]) test(`metin açıklaması düzenlenince ve taşınınca oku ile kutusu bozulmaz (${rotate} derece)`, async () => {
  let d = open(await makePdf({ rotate }))
  await d.edit({ type: 'notes', notes: [
    { page: 0, color: RED, kind: 'text', x: 320, y: 400, width: 180, text: 'Şu ölçü', size: 12, boxed: true, tip: [240, 330] },
    { page: 0, color: RED, kind: 'text', x: 250, y: 500, width: 180, text: 'Yorum', size: 12, boxed: true }] })
  d = reopen(d)
  const cream = (r: number, g: number, b: number): boolean => r > 245 && g > 240 && b > 200 && b < 235
  const tip = (x = 240, y = 330): number => count(d.render(0, 1), { x: x - 3, y: y - 3, w: 14, h: 14 }, isRed)
  expect(tip()).toBeGreaterThan(10)
  const small = count(d.render(0, 1), { x: 318, y: 398, w: 190, h: 60 }, cream)
  expect(small).toBeGreaterThan(300)
  await d.edit({ type: 'noteText', page: 0, index: 0, text: 'Şu ölçüyü İğdır şantiyesine sor' })
  expect(tip()).toBeGreaterThan(10)
  expect(count(d.render(0, 1), { x: 318, y: 398, w: 190, h: 60 }, cream)).toBeGreaterThan(small * 1.5)
  const r = (await d.marks(0)).notes[0].rect
  await d.edit({ type: 'noteMove', page: 0, index: 0, x: r.x + 30, y: r.y + 40 })
  await d.edit({ type: 'noteText', page: 0, index: 0, text: 'Kısa' })
  d = reopen(d)
  expect(tip(270, 370)).toBeGreaterThan(10)
  expect(count(d.render(0, 1), { x: 350, y: 440, w: 30, h: 24 }, cream)).toBeGreaterThan(200)
  await d.edit({ type: 'noteText', page: 0, index: 1, text: 'Yeni yorum' })
  expect(count(d.render(0, 1), { x: 250, y: 500, w: 60, h: 26 }, cream)).toBeGreaterThan(300)
  d.close()
})

test('metin düzeltmeleri: eklenen ve değiştirilen yazı; değiştirme hangi parçasından silinirse silinsin tümüyle gider', async () => {
  let d = open(await makePdf())
  const rects = [{ x: 72, y: 80, w: 60, h: 20 }]
  await d.edit({ type: 'notes', notes: [
    { page: 0, color: RED, kind: 'caret', x: 200, y: 200, h: 20, text: 'arada' },
    { page: 0, color: RED, kind: 'replace', rects, text: 'İkinci' }, { page: 0, color: RED, kind: 'replace', rects, text: 'Üçüncü' }] })
  d = reopen(d)
  const kinds = async (): Promise<string[]> => (await d.marks(0)).notes.map((n) => `${n.kind}:${n.text}`)
  expect(await kinds()).toEqual(['caret:arada', 'caret:İkinci', 'strikeout:', 'caret:Üçüncü', 'strikeout:'])
  expect(count(d.render(0, 1), { x: 192, y: 210, w: 16, h: 18 }, isRed)).toBeGreaterThan(20)
  await d.edit({ type: 'noteDelete', page: 0, index: 2 })
  expect(await kinds()).toEqual(['caret:arada', 'caret:Üçüncü', 'strikeout:'])
  await d.edit({ type: 'noteDelete', page: 0, index: 1 })
  expect(await kinds()).toEqual(['caret:arada'])
  d.close()
})

for (const rotate of [0, 90]) test(`silgi çizimin yalnızca değdiği parçasını siler (${rotate} derece)`, async () => {
  let d = open(await makePdf({ rotate }))
  await d.edit({ type: 'notes', notes: [
    { page: 0, color: RED, kind: 'ink', width: 3, strokes: [[[250, 300], [350, 300]], [[250, 340], [350, 340]]] },
    { page: 0, color: RED, kind: 'ink', width: 3, strokes: [[[250, 400], [260, 400]]] }] })
  await d.edit({ type: 'erase', page: 0, radius: 6, paths: [[[300, 280], [300, 320]], [[245, 400], [265, 400]]] })
  d = reopen(d)
  expect((await d.marks(0)).notes).toHaveLength(1)
  const img = d.render(0, 1)
  const red = (x: number, y: number, w: number): number => count(img, { x, y: y - 3, w, h: 6 }, isRed)
  expect(red(255, 300, 35)).toBeGreaterThan(60)
  expect(red(310, 300, 35)).toBeGreaterThan(60)
  expect(red(296, 300, 8)).toBe(0)
  expect(red(255, 340, 90)).toBeGreaterThan(160)
  await expect((async () => d.edit({ type: 'erase', page: 0, radius: 6, paths: [[[100, 700]]] }))()).rejects.toThrow('Silgi')
  d.close()
})

test('sayfaya iliştirilen dosya ekler arasında görünür ve aynen geri alınır', async () => {
  let d = open(await makePdf())
  const bytes = new TextEncoder().encode('ölçü tablosu')
  await d.edit({ type: 'attachNote', page: 0, x: 300, y: 300, color: RED, file: { name: 'ölçü ğ.txt', bytes } })
  d = reopen(d)
  const [n] = (await d.marks(0)).notes
  expect([n.kind, n.text, n.movable, n.editable]).toEqual(['file', 'ölçü ğ.txt', true, false])
  const [a] = d.pageAttachments(0, 1)
  expect([a.name, a.size]).toEqual(['ölçü ğ.txt', bytes.length])
  expect(Buffer.from(d.attachment(a.key)).equals(Buffer.from(bytes))).toBe(true)
  expect(count(d.render(0, 1), { x: 300, y: 300, w: 18, h: 18 }, isRed)).toBeGreaterThan(40)
  await expect(d.edit({ type: 'attachNote', page: 0, x: 0, y: 0, color: RED })).rejects.toThrow('Dosya')
  d.close()
})
