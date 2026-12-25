/** Taranmış sayfadaki yazıları bilgisayarın içinde tanır (Tesseract, Apache-2.0). İnternete hiçbir şey gönderilmez. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Item } from './overlay'
import type { Env } from './jobs'
import { using } from './jobs'
import { png } from './layout'

const need = createRequire(import.meta.url)
interface Api {
  Init(path: null, langs: string, oem: number): number
  SetVariable(k: string, v: string): void
  SetImageFile(exif: number, angle: number): number
  FindLines(): number
  GetGradient(): number
  Recognize(m: null): number
  GetJSONText(): string
}
interface Box { x0: number; y0: number; x1: number; y1: number }
interface Core { FS: { writeFile(n: string, b: Uint8Array): void }; TessBaseAPI: new () => Api }
export interface Json { blocks: { paragraphs: { lines: { bbox: Box; baseline: Box; words: { text: string; bbox: Box; confidence: number }[] }[] }[] }[] }
export interface OcrPage { page: number; angle: number; items: Item[]; words: number; confidence: number }

export async function start(langs: string): Promise<{ api: Api; core: Core }> {
  const dir = dirname(need.resolve('tesseract.js-core/package.json'))
  const make = need('tesseract.js-core/tesseract-core-simd-lstm') as (o: object) => Promise<Core>
  const core = await make({ wasmBinary: readFileSync(join(dir, 'tesseract-core-simd-lstm.wasm')), print: () => undefined, printErr: () => undefined })
  for (const l of langs.split('+')) {
    if (!['tur', 'eng'].includes(l)) throw new Error('Bu dil kurulu değil.')
    core.FS.writeFile(`./${l}.traineddata`, gunzipSync(readFileSync(join(dirname(need.resolve(`@tesseract.js-data/${l}/package.json`)), '4.0.0_best_int', `${l}.traineddata.gz`))))
  }
  const api = new core.TessBaseAPI()
  if (api.Init(null, langs, 1) !== 0) throw new Error('Yazı tanıma başlatılamadı.')
  api.SetVariable('user_defined_dpi', '300')
  return { api, core }
}

export async function ocr(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string, deskew: boolean): Promise<OcrPage[]> {
  const { api, core } = await start(langs)
  return using(env.m, bytes, password, async (d) => {
    const out: OcrPage[] = []
    for (const [n, page] of pages.entries()) {
      env.progress(`${page + 1}. sayfa tanınıyor`, (100 * n) / pages.length)
      const size = d.info().pages[page]
      const dpi = Math.min(300, (5000 / Math.max(size.width, size.height)) * 72)
      const show = (): void => { const b = d.render(page, dpi / 72, true); core.FS.writeFile('/input', png(b.width, b.height, b.data)); if (api.SetImageFile(1, 0) === 1) throw new Error('Sayfa görüntüsü okunamadı.') }
      show()
      let angle = 0
      if (deskew) {
        api.FindLines()
        angle = (Math.atan(api.GetGradient()) * 180) / Math.PI
        if (!Number.isFinite(angle) || Math.abs(angle) < 0.25 || Math.abs(angle) > 15) angle = 0
        if (angle) { d.edit({ type: 'straighten', page, angle }); show() }
      }
      api.Recognize(null)
      const k = 72 / dpi
      const items: Item[] = []
      const sure: number[] = []
      for (const b of (JSON.parse(api.GetJSONText()) as Json).blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
        const { x0, y0, x1, y1 } = l.baseline
        const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0
        for (const w of l.words) {
          if (w.confidence < 20 || !w.text.trim()) continue
          sure.push(w.confidence)
          const base = y0 + slope * ((w.bbox.x0 + w.bbox.x1) / 2 - x0)
          items.push({ kind: 'text', hidden: true, text: `${w.text} `, x: w.bbox.x0 * k, y: base * k, width: (w.bbox.x1 - w.bbox.x0) * k * 1.02, size: Math.max(3, ((l.bbox.y1 - l.bbox.y0) * k) / 1.05) })
        }
      }
      out.push({ page, angle, items, words: sure.length, confidence: sure.length ? sure.reduce((a, b) => a + b, 0) / sure.length : 0 })
    }
    return out
  })
}
/** Tanınacak yazısı olmayan, yani zaten seçilebilir metin taşıyan sayfaları ayırır. */
export const textless = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> =>
  using(env.m, bytes, password, (d) => pages.filter((p) => d.withText(p, (_, tp) => d.m.FPDFText_CountChars(tp)) < 8))
