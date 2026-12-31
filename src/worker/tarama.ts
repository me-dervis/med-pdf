/** Rust'la yazılmış tarama hattının (`pas/`) uygulamaya açılan kapısı. Sayfalar tek süreçte, birçok iş parçacığında okunur. */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { face, families } from '../engine/families'
import { folder, native } from '../engine/native'
import { PdfDocument } from '../engine/pdf-document'
import { subset } from '../engine/subset'
import type { Env } from './jobs'
import { using } from './jobs'
import { commonFont, DRAW, LAYER, liftPage, ocrPage, READ, type LiftPage, type OcrPage, type Reply, type Task } from './okunan'

const need = createRequire(import.meta.url)
export const textless = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> =>
  using(env.m, bytes, password, (d) => pages.filter((p) => d.withText(p, (_, tp) => d.m.FPDFText_CountChars(tp)) < 8))
export const scannedPages = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> => using(env.m, bytes, password, (d) => pages.filter((p) => d.editPage(p).scanned))

const CODES = [...Array.from({ length: 0x250 }, (_, i) => i), 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022]
/** Harflerin eni, mürekkep alanı ve kıyı boşlukları, yazı tipinin kendi çiziminden ölçülür. */
function glyphs(d: PdfDocument, family: string, bold: boolean): number[] {
  const { m } = d
  const f = face(family, bold, false)
  const codes = CODES.filter((c) => c > 32 && f.has(c))
  const data = subset(f.bytes, codes)
  const font = d.withBytes(data, (p) => m.FPDFText_LoadFont(d.doc, p, data.length, 2, true))
  const of = (code: number): number[] => {
    const w = d.withMem(4, (p) => m.FPDFFont_GetGlyphWidth(font, code, 1000, p) ? d.view().getFloat32(p, true) / 1000 : 0.5)
    const path = m.FPDFFont_GetGlyphPath(font, code, 1)
    let a = 0
    const n = path ? m.FPDFGlyphPath_CountGlyphSegments(path) : 0
    let [px, py, sx, sy] = [0, 0, 0, 0]
    const pts: [number, number, number][] = Array.from({ length: Math.max(0, n) }, (_, i) => { const g = m.FPDFGlyphPath_GetGlyphPathSegment(path, i); return d.withMem(8, (p) => { m.FPDFPathSegment_GetPoint(g, p, p + 4); return [m.FPDFPathSegment_GetType(g), d.view().getFloat32(p, true), d.view().getFloat32(p + 4, true)] }) })
    const to = (x: number, y: number): void => { a += (px * y - x * py) / 2; px = x; py = y }
    for (let i = 0; i < pts.length; i++) {
      const [kind, x, y] = pts[i]
      if (kind === 2) { to(sx, sy); [px, py, sx, sy] = [x, y, x, y] }
      else if (kind === 1 && i + 2 < pts.length) {
        const [ax, ay, bx, by, cx, cy] = [px, py, x, y, pts[i + 1][1], pts[i + 1][2]]
        const [ex, ey] = [pts[i + 2][1], pts[i + 2][2]]
        for (let q = 1; q <= 4; q++) { const t = q / 4; const u = 1 - t; to(u * u * u * ax + 3 * u * u * t * bx + 3 * u * t * t * cx + t * t * t * ex, u * u * u * ay + 3 * u * u * t * by + 3 * u * t * t * cy + t * t * t * ey) }
        i += 2
      } else to(x, y)
    }
    to(sx, sy)
    if (!pts.length) return [w, Math.abs(a), 0, 0, 0]
    const [xs, ys] = [pts.map((p) => p[1]), pts.map((p) => p[2])]
    return [w, Math.abs(a), Math.min(...xs), w - Math.max(...xs), Math.max(...ys)]
  }
  // Tipte bulunmayan bütün harfler aynı ölçüyü verir.
  return [codes.length, ...of(0xe123), ...codes.flatMap((c) => [c, ...of(c)])]
}
/** Kullanılabilecek yazı tipleri ve düz, kalın harflerinin ölçüleri. */
let known: { names: string[]; sizes: Float64Array } | undefined
function fonts(m: WrappedPdfiumModule): NonNullable<typeof known> {
  if (known) return known
  const have = families()
  const list = ['Arial', 'Times New Roman', 'Calibri', 'Verdana'].filter((f) => have.includes(f))
  const names = list.length ? list : [have[0]]
  const d = PdfDocument.open(m, Buffer.from('%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'))
  try { return known = { names, sizes: new Float64Array(names.flatMap((f) => [...glyphs(d, f, false), ...glyphs(d, f, true)])) } } finally { d.close() }
}

/** Belleğe bir kez açılan dil verileri. */
const models = new Set<string>()
export class Scan {
  private constructor(private id: number) {}
  /** `bare`: notlar ve form kutuları okunmaz. `team`: kaç sayfa birlikte okunur. */
  static open(m: WrappedPdfiumModule, bytes: Uint8Array, password: string, langs: string, o: { bare: boolean; team: number }): Scan {
    for (const l of langs.split('+')) {
      if (!['tur', 'eng'].includes(l)) throw new Error('Bu dil kurulu değil.')
      if (models.has(l)) continue
      native.taramaDil(l, gunzipSync(readFileSync(join(dirname(need.resolve(`@tesseract.js-data/${l}/package.json`)), '4.0.0_best_int', `${l}.traineddata.gz`))))
      models.add(l)
    }
    const libs = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => join(folder, `embedpdf-${i}.dll`)).filter((f) => existsSync(f))
    const f = o.bare ? fonts(m) : { names: [], sizes: new Float64Array() }
    const id = native.taramaAc(libs.join('\n'), bytes, password, langs, f.names.join('\n'), f.sizes, o.bare, o.team)
    if (!id) throw new Error('Yazı tanıma başlatılamadı.')
    return new Scan(id)
  }
  /** İşleri sıraya koyar, biten her sayfayı bildirir; hepsi bitince döner. */
  async run(kind: number, tasks: Task[], reply: (r: Reply) => void): Promise<void> {
    for (const t of tasks) native.taramaIs(this.id, kind, t.page, t.deskew ?? false, t.raw ?? null, t.font ?? 0)
    for (let left = tasks.length; left;) {
      const r = native.taramaAl(this.id)
      if (!r) { await new Promise((ok) => setTimeout(ok, 10)); continue }
      if (r[1]) left--
      reply({ page: r[0], state: r[1], data: r[2], picture: r[3] })
    }
  }
  close(): void { native.taramaKapat(this.id) }
}
async function all(s: Scan, kind: number, tasks: Task[]): Promise<Reply[]> {
  const out: Reply[] = []
  await s.run(kind, tasks, (r) => { if (r.state === 2) throw new Error(Buffer.from(r.data).toString()); if (r.state) out.push(r) })
  return out.sort((a, b) => a.page - b.page)
}
export async function readScan(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string, team = 4): Promise<LiftPage[]> {
  const s = Scan.open(env.m, bytes, password, langs, { bare: true, team })
  try {
    const raw = await all(s, READ, pages.map((page) => ({ page })))
    const font = commonFont(raw.map((r) => r.data))
    return (await all(s, DRAW, raw.map((r) => ({ page: r.page, raw: r.data, font })))).map(liftPage)
  } finally { s.close() }
}
export async function ocr(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string, deskew: boolean): Promise<OcrPage[]> {
  const s = Scan.open(env.m, bytes, password, langs, { bare: false, team: 4 })
  try { return (await all(s, LAYER, pages.map((page) => ({ page, deskew })))).map(ocrPage) } finally { s.close() }
}

let open: Scan | undefined
/** İş sürecinde açık kalan okuma. */
export const scanOpen = (env: Env, bytes: Uint8Array, password: string, langs: string, bare: boolean, team: number): void => { open = Scan.open(env.m, bytes, password, langs, { bare, team }) }
export const scanRun = async (env: Env, kind: number, tasks: Task[]): Promise<void> => { if (!open) throw new Error('Okunacak belge açılmadı.'); await open.run(kind, tasks, env.reply ?? (() => undefined)) }
