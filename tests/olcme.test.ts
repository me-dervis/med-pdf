import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { degrees, PDFDocument, PDFName, PDFString, rgb } from '@cantoo/pdf-lib'
import { beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { areaOf, crosses, degreesText, lengthOf, locate, result, show } from '../src/shared/measure'
import { drawing, setLayers } from '../src/worker/drawing'
import type { Env } from '../src/worker/jobs'
import { layered } from './fixtures'

let env: Env
beforeAll(async () => { env = { m: await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'))), progress: () => undefined } })

test('uzunluk, alan, ölçek ve birim', () => {
  const box: [number, number][] = [[0, 0], [72, 0], [72, 144], [0, 144]]
  expect([lengthOf(box), lengthOf(box, true), areaOf(box)]).toEqual([288 , 432, 72 * 144])
  const m = { page: 0, points: box, closed: true }
  expect(result({ ...m, kind: 'distance', points: [[0, 0], [72, 0]], closed: false }, 100, 'm')).toBe('2,54 m')
  expect(result({ ...m, kind: 'area' }, 100, 'm')).toBe(`${show(2.54 * 5.08, 'm²')}, çevre 15,24 m`)
  expect(result({ ...m, kind: 'perimeter' }, 1, 'inç')).toBe('6 inç')
  expect([show(1234.56, 'm'), show(0.00123, 'km'), show(0, 'mm')]).toEqual(['1.234,6 m', '0,00123 km', '0 mm'])
  expect([crosses(box), crosses([[0, 0], [10, 10], [10, 0], [0, 10]])]).toEqual([false, true])
})

const red = (d: PdfDocument, x: number, y: number): boolean => { const r = d.render(0, 1); const o = (y * r.width + x) * 4; return r.data[o] > 200 && r.data[o + 1] < 80 }
test('katmanlar okunur, gizlenir, gösterilir; kilitli katman değişmez', async () => {
  let b = await layered()
  expect((await drawing(env, b)).layers).toEqual([{ index: 0, name: 'Duvarlar', on: true, locked: false }, { index: 1, name: 'Ölçüler', on: false, locked: false }, { index: 2, name: 'Pafta', on: true, locked: true }])
  let d = PdfDocument.open(env.m, b)
  expect([red(d, 60, 60), red(d, 160, 60)]).toEqual([true, false])
  d.close()
  b = await setLayers(env, b, [false, true, false])
  expect((await drawing(env, b)).layers.map((l) => l.on)).toEqual([false, true, true])
  d = PdfDocument.open(env.m, b)
  expect([red(d, 60, 60), red(d, 160, 60)]).toEqual([false, true])
  d.close()
  await expect(setLayers(env, await (await PDFDocument.create()).save(), [])).rejects.toThrow()
})

test.each([0, 90, 180, 270])('belgede yazılı ölçek ve coğrafi konum (%i derece dönük sayfa)', async (turn) => {
  const p = await PDFDocument.create()
  const page = p.addPage([400, 600])
  page.setRotation(degrees(turn))
  page.drawRectangle({ x: 0, y: 0, width: 5, height: 5, color: rgb(0, 0, 0) })
  const c = p.context
  page.node.set(PDFName.of('VP'), c.obj([
    { Type: 'Viewport', BBox: [0, 0, 400, 300], Measure: { Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 cm = 1 m'), X: [{ Type: 'NumberFormat', U: PDFString.of('m'), C: 0.0352777778 }], D: [{ U: PDFString.of('m'), C: 1 }], A: [{ U: PDFString.of('m2'), C: 1 }] } },
    { Type: 'Viewport', BBox: [100, 500, 300, 300], Measure: { Type: 'Measure', Subtype: 'GEO', GPTS: [41, 28, 42, 28, 42, 30, 41, 30], LPTS: [0, 0, 0, 1, 1, 1, 1, 0] } }
  ]))
  const [f] = (await drawing(env, await p.save())).pages
  expect(f.unit).toBe('m')
  expect(f.per).toBeCloseTo(100, 2)
  // Alanın ortası (200, 400): enlem 41,5 ve boylam 29.
  const [x, y] = ({ 0: [200, 200], 90: [400, 200], 180: [200, 400], 270: [200, 200] } as Record<number, number[]>)[turn]
  const at = locate(f.regions[0], x, y)!
  expect([at.lat, at.lon].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([41.5, 29])
  expect(degreesText(at)).toBe('41,50000° K, 29,00000° D')
  expect(locate(f.regions[0], 0, 0)).toBeNull()
})
