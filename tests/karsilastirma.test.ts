import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { PDFDocument, rgb, StandardFonts } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { cleanSettings } from '../src/main/settings'
import { diff } from '../src/shared/diff'
import { cleanSteps } from '../src/shared/tools'
import { compare } from '../src/worker/compare'
import type { Env } from '../src/worker/jobs'
import { png } from '../src/worker/layout'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })

/** Farklar uygulanınca eski dizi yeniye dönüşmeli. */
const apply = (a: string[], b: string[]): string[] => { const out: string[] = []; let i = 0; for (const h of diff(a, b)) { out.push(...a.slice(i, h.a[0]), ...b.slice(...h.b)); i = h.a[1] } return [...out, ...a.slice(i)] }
test('fark: küçük, rastgele ve çok uzun diziler', () => {
  expect(diff(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([{ a: [1, 2], b: [1, 2] }])
  expect(diff(['a'], ['a'])).toEqual([])
  expect(diff([], ['a'])).toEqual([{ a: [0, 0], b: [0, 1] }])
  let seed = 7
  const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  for (let k = 0; k < 200; k++) {
    const a = Array.from({ length: rnd(30) }, () => 'abcd'[rnd(4)])
    const b = a.flatMap((w) => rnd(5) === 0 ? [] : rnd(5) === 0 ? [w, 'x'] : [w])
    expect(apply(a, b)).toEqual(b)
  }
  const long = Array.from({ length: 60_000 }, (_, i) => `s${i % 9000}-${rnd(50)}`)
  const next = long.flatMap((w, i) => i % 5000 === 77 ? ['yeni', w] : i % 7000 === 3 ? [] : [w])
  const started = performance.now()
  const h = diff(long, next)
  expect(performance.now() - started).toBeLessThan(4000)
  expect(apply(long, next)).toEqual(next)
  expect(h.length).toBeLessThan(30)
})

async function make(pages: { lines: string[]; box?: number }[]): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const f = await p.embedFont(StandardFonts.Helvetica)
  for (const x of pages) {
    const page = p.addPage([400, 500])
    x.lines.forEach((l, i) => page.drawText(l, { x: 40, y: 440 - i * 24, size: 14, font: f }))
    if (x.box) page.drawRectangle({ x: 100, y: 100, width: x.box, height: 60, color: rgb(0, 0.3, 0.6) })
  }
  return p.save()
}
const file = (bytes: Uint8Array, name: string) => ({ bytes, password: '', name })
test('metin ve görünüş farkları doğru sayfada; araya sayfa girince eşleşme kaymaz; işaretli kopya', async () => {
  const old = await make([{ lines: ['Kira bedeli 5000 lira olarak', 'her ayin birinde odenir'] }, { lines: ['Ikinci madde aynen kalir'], box: 80 }, { lines: ['Ucuncu madde burada duruyor'], box: 50 }])
  const now = await make([{ lines: ['Kira bedeli 7500 lira olarak', 'her ayin odenir'] }, { lines: ['Araya giren yeni sayfa'] }, { lines: ['Ikinci madde aynen kalir'], box: 80 }, { lines: ['Ucuncu madde burada duruyor'], box: 120 }])
  const { report, marked } = await compare(env, file(old, 'eski.pdf'), file(now, 'yeni.pdf'), true, true)
  expect(report.lines.filter((l) => l.page !== undefined).map((l) => [l.page, l.text])).toEqual([
    [0, '“5000” yerine “7500”'], [0, 'Silindi: “birinde”'], [1, 'Eklendi: “Araya giren yeni sayfa”'], [3, 'Görünüşü değişmiş (resim, çizim, renk ya da yazı biçimi)']])
  expect(report.title).toBe('4 fark bulundu')
  const d = PdfDocument.open(env.m, marked!)
  expect((await d.marks(0)).notes.map((n) => [n.kind, n.text])).toEqual([['highlight', ''], ['caret', 'Eskisi: 5000'], ['caret', 'Silindi: birinde']])
  const s = d.render(0, 1.5)
  await writeFile('test-results/fark.png', png(s.width, s.height, s.data))
  d.close()
  const same = await compare(env, file(old, 'a'), file(old, 'b'), true, true)
  expect([same.report.title, same.marked]).toEqual(['Fark bulunamadı', null])
})

test('saklanan adımlar temizlenir: bilinmeyen araç, yabancı alan ve parola kalmaz', () => {
  const raw = [{ tool: 'watermark', values: { text: 'TASLAK', yabanci: 1 } }, { tool: 'mail' }, { tool: 'protect', values: { owner: 'gizli', user: 'x' } }, null]
  const s = cleanSteps(raw)
  expect(s.map((x) => x.tool)).toEqual(['watermark', 'protect'])
  expect(s[0].values).toMatchObject({ text: 'TASLAK' })
  expect(s[0].values).not.toHaveProperty('yabanci')
  expect(s[1].values.owner).toBe('gizli')
  expect(JSON.stringify(cleanSettings({ recipes: [{ name: ' Arşiv ', steps: raw }, { name: '', steps: raw }, { name: 'boş', steps: [] }] }).recipes)).not.toMatch(/gizli/)
  expect(cleanSettings({ recipes: [{ name: ' Arşiv ', steps: raw }] }).recipes[0].name).toBe('Arşiv')
})
