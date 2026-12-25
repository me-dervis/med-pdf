import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, PDFName } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { FIND, findAll, snippet } from '../src/shared/match'
import type { Color, Edit, NewNote } from '../src/shared/types'
import { exportForm, exportNotes, importNotes, parseCsv, parseXml, readForm, type FieldValue } from '../src/worker/fdf'
import { searchFolder } from '../src/worker/folder-search'
import type { Env } from '../src/worker/jobs'
import { makePdf } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })
const open = (b: Uint8Array): PdfDocument => PdfDocument.open(env.m, b)
async function edited(b: Uint8Array, ...edits: Edit[]): Promise<Uint8Array> {
  const d = open(b)
  for (const e of edits) await d.edit(e)
  const out = d.save(false)
  d.close()
  return out
}
const color: Color = [200, 40, 30]
const NOTES: NewNote[] = [
  { page: 0, color, kind: 'comment', x: 300, y: 80, text: 'Şu "satır" <yanlış> & eksik\nikinci satır' },
  { page: 0, color, kind: 'highlight', rects: [{ x: 50, y: 60, w: 90, h: 14 }] },
  { page: 0, color, kind: 'ink', strokes: [[[100, 200], [140, 240], [180, 200]]], width: 3 },
  { page: 0, color, kind: 'cloud', points: [[220, 300], [320, 300], [320, 380], [220, 380]], width: 2 },
  { page: 0, color, kind: 'arrow', from: [60, 420], to: [160, 460], width: 2 },
  { page: 0, color, kind: 'oval', x: 60, y: 500, w: 90, h: 50, width: 2 },
  { page: 1, color, kind: 'text', x: 60, y: 120, width: 200, text: 'Açıklama ğüşı', size: 14 },
  { page: 1, color, kind: 'stamp', x: 300, y: 120, text: 'ONAYLANDI' }
]
const dark = (d: PdfDocument, page: number, r: { x: number; y: number; w: number; h: number }): number => { const b = d.render(page, 1); let n = 0; for (let y = Math.round(r.y); y < r.y + r.h; y++) for (let x = Math.round(r.x); x < r.x + r.w; x++) if (b.data[(y * b.width + x) * 4 + 1] < 170) n++; return n }

for (const format of ['fdf', 'xfdf'] as const) test(`notlar ${format} ile dışarı çıkar ve boş kopyaya aynı yerde, görünür olarak döner`, async () => {
  const blank = await makePdf({ pages: ['Bir', 'Iki'] })
  let full = await edited(blank, { type: 'notes', notes: NOTES, author: 'Çağrı' })
  full = await edited(full, { type: 'reply', page: 0, index: 0, text: 'Düzelttim', author: 'Işık' })
  const out = await exportNotes(env, full, format, 'a.pdf')
  expect(out.count).toBe(9)
  if (format === 'xfdf') expect(Buffer.from(out.bytes).toString()).toContain('inreplyto=')
  const back = await importNotes(env, blank, out.bytes)
  expect(back).toMatchObject({ added: 9, skipped: 0 })
  const [a, b] = [open(full), open(back.bytes)]
  for (const p of [0, 1]) {
    const [x, y] = [a, b].map((d) => d.notes(p, 1).map((n) => ({ kind: n.kind, text: n.text, author: n.author, reply: n.replyTo, r: [n.rect.x, n.rect.y, n.rect.w, n.rect.h].map(Math.round) })))
    expect(y.map(({ r: _, ...n }) => n)).toEqual(x.map(({ r: _, ...n }) => n))
    y.forEach((n, i) => n.r.forEach((v, k) => expect(Math.abs(v - x[i].r[k])).toBeLessThan(4)))
    for (const n of a.notes(p, 1)) if (n.replyTo === null) expect(dark(b, p, n.rect), `${format} ${n.kind}`).toBeGreaterThan(dark(a, p, n.rect) * 0.5)
  }
  expect(a.notes(0, 1).find((n) => n.replyTo !== null)).toMatchObject({ text: 'Düzelttim', replyTo: 0 })
  a.close(); b.close()
  // Aynı dosya ikinci kez alınırsa notlar çiftlenmez.
  await expect(importNotes(env, back.bytes, out.bytes)).rejects.toThrow(/zaten var/)
})

test('içe alınan notlardaki eylemler alınmaz; bozuk dosya ve dış varlık zarar vermez', async () => {
  const blank = await makePdf({ pages: ['Bir'] })
  const evil = Buffer.from('%FDF-1.2\n1 0 obj<</FDF<</Annots[2 0 R]>>>>endobj\n2 0 obj<</Type/Annot/Subtype/Text/Rect[10 10 30 30]/Page 0/Contents(x)/NM(e)/A<</S/JavaScript/JS(app.alert\\(1\\))>>/AA<</E<</S/Launch/F(calc.exe)>>>>>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')
  const { bytes, added } = await importNotes(env, blank, evil)
  expect(added).toBe(1)
  const doc = await PDFDocument.load(bytes)
  const a = doc.getPage(0).node.Annots()!.lookup(0) as never as { has(n: PDFName): boolean }
  expect([a.has(PDFName.of('A')), a.has(PDFName.of('AA'))]).toEqual([false, false])
  expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/JavaScript|calc\.exe/)
  await expect(importNotes(env, blank, Buffer.from('merhaba'))).rejects.toThrow(/XFDF dosyası değil/)
  const x = parseXml('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///c:/windows/win.ini">]><a b="1 &lt; 2">&x;<c/><![CDATA[<z>]]></a>')
  expect(x.kids[0]).toMatchObject({ tag: 'a', attrs: { b: '1 < 2' } })
  expect(x.kids[0].text).toBe('&x;<z>')
})

async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const p = doc.addPage([400, 400])
  const f = doc.getForm()
  f.createTextField('kisi.ad').addToPage(p, { x: 20, y: 340, width: 200, height: 24 })
  f.createTextField('not').addToPage(p, { x: 20, y: 300, width: 200, height: 24 })
  f.createCheckBox('onay').addToPage(p, { x: 20, y: 260, width: 18, height: 18 })
  const c = f.createDropdown('il'); c.addOptions(['Ankara', 'İzmir']); c.addToPage(p, { x: 20, y: 220, width: 120, height: 22 })
  return doc.save()
}
test('form verisi her biçimde dışarı çıkar ve boş formu aynı şekilde doldurur', async () => {
  const empty = await form()
  const values: FieldValue[] = [{ name: 'kisi.ad', value: 'Ayşe; "Öz"\nIşık' }, { name: 'not', value: '=1+1' }, { name: 'onay', value: 'evet' }, { name: 'il', value: 'İzmir' }]
  const full = await edited(empty, { type: 'formData', values })
  const read = async (b: Uint8Array): Promise<unknown> => { const d = open(b); const f = (await d.marks(0)).fields.map((x) => [x.name, x.kind === 'checkbox' ? x.checked : x.value]); d.close(); return Object.fromEntries(f) }
  const want = await read(full)
  expect(want).toMatchObject({ onay: true, il: 'İzmir', not: '=1+1' })
  for (const f of ['fdf', 'xfdf', 'csv', 'json']) {
    const { bytes, count } = await exportForm(env, full, f, 'form.pdf')
    expect(count).toBe(4)
    if (f === 'csv') expect(Buffer.from(bytes).toString()).toContain(`"'=1+1"`)
    const again = await edited(empty, { type: 'formData', values: await readForm(env, bytes, f) })
    expect(await read(again), f).toEqual(want)
  }
  await expect(edited(empty, { type: 'formData', values: [{ name: 'yok', value: '1' }] })).rejects.toThrow(/eşleşmiyor/)
  expect(parseCsv('a,b\n1,"x, y"\n')).toEqual([['a', 'b'], ['1', 'x, y']])
})

test('arama seçenekleri: aksan, büyük harf, tam sözcük, yakınlık, bölünmüş sözcük', () => {
  const t = 'İSTANBUL Büyükşehir, istanbul’da ılık. Fatura no ve son ödeme tarihi: bel\u0002\nge'
  const n = (q: string, o = {}): number => findAll(t, q, { ...FIND, ...o }).length
  expect([n('istanbul'), n('ISTANBUL'), n('buyuksehir'), n('ilik')]).toEqual([2, 2, 1, 1])
  expect([n('buyuksehir', { accents: true }), n('büyükşehir', { accents: true }), n('istanbul', { matchCase: true })]).toEqual([0, 1, 1])
  expect([n('fatura tarihi'), n('fatura tarihi', { near: true }), n('tarihi istanbul ödeme', { near: true })]).toEqual([0, 1, 1])
  expect([n('büyük'), n('büyük', { word: true }), n('belge')]).toEqual([1, 0, 1])
  const [hit] = findAll(t, 'odeme', FIND)
  expect(t.slice(...hit[0])).toBe('ödeme')
  expect(snippet(t, hit)).toContain('son ödeme tarihi')
})

test('belgede seçenekli arama doğru yeri işaretler', async () => {
  const d = open(await makePdf({ pages: ['Fatura numarasi ve son odeme', 'Baska sayfa'] }))
  const [plain] = d.search('odeme', FIND)
  expect(plain.rects).toEqual(d.search('odeme')[0].rects)
  const [near] = d.search('fatura odeme', { ...FIND, near: true })
  expect(near.rects).toHaveLength(2)
  d.close()
})

test('klasörde arama: alt klasör, parolalı dosya ve dizin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'medpdf-klasor-'))
  try {
    await mkdir(join(dir, 'alt'))
    const cache = join(dir, 'dizin')
    await writeFile(join(dir, 'bir.pdf'), await makePdf({ pages: ['Kira sozlesmesi', 'Imza sayfasi'] }))
    await writeFile(join(dir, 'alt', 'iki.pdf'), await makePdf({ pages: ['Bos', 'Yeni kira bedeli'] }))
    await writeFile(join(dir, 'gizli.pdf'), await makePdf({ pages: ['kira'], password: '1234' }))
    await writeFile(join(dir, 'bozuk.pdf'), 'pdf degil')
    const go = (q: string, deep = true): ReturnType<typeof searchFolder> => searchFolder(env, dir, q, FIND, deep, cache)
    const r = await go('KİRA')
    expect(r.hits.map((h) => [h.name.replace('\\', '/'), h.page]).sort()).toEqual([['alt/iki.pdf', 1], ['bir.pdf', 0]])
    expect(r.unread.sort()).toEqual(['bozuk.pdf', 'gizli.pdf'])
    expect((await go('kira', false)).hits).toHaveLength(1)
    expect(await readdir(cache)).toHaveLength(2)
    // Dosya değişince dizin eski yazıyı vermez.
    await writeFile(join(dir, 'bir.pdf'), await makePdf({ pages: ['Tamamen baska'] }))
    await utimes(join(dir, 'bir.pdf'), new Date(), new Date(Date.now() + 5000))
    expect((await go('sozlesmesi')).hits).toHaveLength(0)
    expect((await go('tamamen')).hits).toHaveLength(1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
