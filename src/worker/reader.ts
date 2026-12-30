/** Yazı okuyucu (Tesseract, Apache-2.0). Sayfa bir kez bütün okunur; emin olunamayan ve atlanan yerler büyütülmüş gibi tek tek yeniden okunur. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { PdfDocument } from '../engine/pdf-document'
import { blobs, INK, paper, pgm, undot, unline, type Box, type Paper, type Pic, type Streak } from './scan-image'

const need = createRequire(import.meta.url)
interface Api {
  Init(path: null, langs: string, oem: number): number
  SetVariable(k: string, v: string): void
  SetPageSegMode(mode: number): void
  SetImageFile(exif: number, angle: number): number
  SetRectangle(x: number, y: number, w: number, h: number): void
  FindLines(): number
  GetGradient(): number
  Recognize(m: null): number
  GetJSONText(): string
}
interface Core { FS: { writeFile(n: string, b: Uint8Array): void }; TessBaseAPI: new () => Api }
interface Found { text: string; bbox: Box; confidence: number; symbols: { text: string; bbox: Box; confidence: number }[] }
interface Json { blocks: { paragraphs: { lines: { bbox: Box; baseline: Box; words: Found[] }[] }[] }[] | null }

/** `up`: üst simge, `low`: alt simge. `glue`: önceki parçaya boşluksuz bitişik. */
export interface Word { text: string; conf: number; box: Box; up?: boolean; low?: boolean; /** Alt simge değilse asıl okunduğu harf. */ was?: string; glue?: boolean; /** Harflerinin ölçülen taban çizgisi. */ foot?: number }
export interface Line { baseline: Box; words: Word[] }
/** `bars`: sayfadaki tablo çizgileri ve alt çizgiler. `marks`: harfler ve harf parçaları. */
export interface Read { angle: number; dpi: number; pic: Pic; lines: Line[]; bars: Streak[]; marks: Box[] }

/** Bütün sayfa, tek satır, tek sözcük. */
const [PAGE, ROW, ONE] = [3, 7, 8]
/** Bu güvenin altında kalan sözcük yeniden okunur. */
const SURE = 80
/** Yalnızca harflerden oluşan sözcük; harf yerine geçmiş bir ve dik çizgi de sayılır. */
const LETTERS = /^(?=.*\p{L})[\p{L}1|!/-]+[.,;:]?$/u
/** Üst simgenin sanıldığı işaretler. */
const ODD = /[?*'"’”°®™]/
const alike = (t: string): string => t.replace(/[ıİI1|!l]/g, 'i').toLowerCase()
type Kind = 'text' | 'up' | 'low' | 'dot'
/** Satırın altına sarkan harfler ve işaretler; taban çizgisi bunlardan okunmaz. */
const HANGS = /[gjpqyçşğÇŞ,;()[\]{}|/\\@Q$_ρμβγ]/
type Sign = Found['symbols'][number]
/** Satırın ölçüleri: taban çizgisi, büyük harf boyu, küçük harf boyu. */
interface Rule { foot(x: number): number; cap: number; low: number }
const mid = (a: number, b: number): number => (a + b) / 2
/** Alandaki mürekkebin sınırları. */
function inked(p: Paper, b: Box): Box | null {
  const o: Box = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 }
  for (let y = Math.max(0, b.y0); y <= Math.min(p.h - 1, b.y1); y++) for (let x = Math.max(0, b.x0); x <= Math.min(p.w - 1, b.x1); x++) if (p.gray[y * p.w + x] < INK) { o.x0 = Math.min(o.x0, x); o.x1 = Math.max(o.x1, x); o.y0 = Math.min(o.y0, y); o.y1 = Math.max(o.y1, y) }
  return o.x1 < 0 ? null : o
}
/** Harfin altındaki mürekkep kenarından giren alt çizgi mi? Çengel harfin ortasında durur. */
function under(p: Paper, b: Box, foot: number, cap: number): boolean {
  const ink = inked(p, { ...b, y0: Math.round(foot + cap * 0.1) })
  return !!ink && (ink.x0 - b.x0 < wide(b) * 0.1 || b.x1 - ink.x1 < wide(b) * 0.1)
}
/** Harfin üstünde, düşük çözünürlükte sönük kaldığı için mürekkep sayılmamış bir nokta var mı? */
function dotted(p: Paper, b: Box, cap: number): boolean {
  let rows = 0
  // İlk sıralar harfin kendi bulanık kenarıdır.
  for (let y = Math.max(0, Math.round(b.y0 - cap * 0.5)); y < b.y0 - Math.max(2, cap * 0.1); y++) {
    let dark = 255
    for (let x = b.x0; x <= b.x1; x++) dark = Math.min(dark, p.gray[y * p.w + x])
    if (dark < 215) rows++
  }
  return rows >= Math.max(2, cap * 0.08)
}
/** Yatık çizgilerden oluşan işarette kaç çizgi var: eşittirde iki, tirede bir. Harfse sıfır. Bulanık taramada çizgiler birbirine değebilir. */
function stripes(p: Paper, list: Box[], cap: number): number {
  if (list.length > 2) return 0
  const b = join2(list)
  if (wide(b) < cap * 0.25 || wide(b) > cap * 1.6 || high(b) > cap * 0.62 || wide(b) < high(b) * 1.1 || !list.every((x) => wide(x) > 0.8 * wide(b) && wide(x) > high(x) * 1.1)) return 0
  const pad = list.length > 1 ? 0 : Math.round(cap * 0.35)
  const [from, to] = [Math.max(0, b.y0 - pad), Math.min(p.h - 1, b.y1 + pad)]
  const rows = Array.from({ length: to - from + 1 }, (_, y) => { let n = 0; for (let x = b.x0; x <= b.x1; x++) n += 255 - p.gray[(from + y) * p.w + x]; return n / wide(b) })
  const cut = Math.max(...rows) * 0.6
  const runs: [number, number][] = []
  rows.forEach((v, y) => { if (v < cut) return; if (runs.at(-1)?.[1] === y - 1) runs.at(-1)![1] = y; else runs.push([y, y]) })
  if (runs.some(([a, z]) => z - a + 1 > cap * 0.3)) return 0
  // İki yanı boşsa çizgidir; üstündeki ya da altındaki harf buraya karışmamalı.
  return runs.length <= 2 ? runs.length : 0
}
const BARS = /^[-–—=~_]+$/
const join2 = (list: Box[]): Box => ({ x0: Math.min(...list.map((b) => b.x0)), y0: Math.min(...list.map((b) => b.y0)), x1: Math.max(...list.map((b) => b.x1)), y1: Math.max(...list.map((b) => b.y1)) })
/** Artı: ortasından boydan boya iki çizgi geçer, dört köşesi boştur. */
function cross(p: Paper, b: Box): boolean {
  const [w, h] = [wide(b), high(b)]
  if (w < 7 || Math.abs(w - h) > 0.2 * h) return false
  const [cx, cy] = [Math.round(mid(b.x0, b.x1)), Math.round(mid(b.y0, b.y1))]
  const dark = (x: number, y: number): boolean => p.gray[y * p.w + x] < INK
  const part = (n: number, at: (i: number) => boolean): number => { let k = 0; for (let i = 0; i < n; i++) if (at(i)) k++; return k / n }
  if (part(w, (i) => [-1, 0, 1].some((o) => dark(b.x0 + i, cy + o))) < 0.9 || part(h, (i) => [-1, 0, 1].some((o) => dark(cx + o, b.y0 + i))) < 0.9) return false
  const [qw, qh] = [Math.floor(w * 0.32), Math.floor(h * 0.32)]
  return [[b.x0, b.y0], [b.x1 - qw + 1, b.y0], [b.x0, b.y1 - qh + 1], [b.x1 - qw + 1, b.y1 - qh + 1]].every(([x, y]) => part(qw * qh, (i) => dark(x + (i % qw), y + Math.floor(i / qw))) < 0.05)
}
/** Köşeli ayracın sırtı düz, yuvarlak ayracınki kavislidir. */
function square(p: Paper, b: Box, left: boolean): boolean {
  const edge = (f: number): number => { const y = Math.round(b.y0 + (high(b) - 1) * f); for (let i = 0; i < wide(b); i++) if (p.gray[y * p.w + (left ? b.x0 + i : b.x1 - i)] < INK) return i; return wide(b) }
  return mid(edge(0.1), edge(0.9)) - edge(0.5) < 0.18 * wide(b)
}
/** İnce çizginin soluk kenarı da işarete dâhildir. */
const grow = (b: Box): Box => ({ x0: b.x0 - 2, y0: b.y0 - 2, x1: b.x1 + 2, y1: b.y1 + 2 })
const wide = (b: Box): number => b.x1 - b.x0 + 1
const high = (b: Box): number => b.y1 - b.y0 + 1
const middle = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1]
const within = (b: Box, x: number, y: number, pad = 0): boolean => x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad
const score = (list: { text: string; conf: number }[]): number => list.reduce((n, w) => n + w.conf * w.text.length, 0) / Math.max(1, list.reduce((n, w) => n + w.text.length, 0))
/** Harfler arasından daha geniş boşluk: sözcük sınırı. */
const split = (list: Box[], gap: number): Box[][] => {
  const out: Box[][] = []
  let end = -Infinity
  for (const b of [...list].sort((a, c) => a.x0 - c.x0)) { if (b.x0 - end > gap) out.push([]); out.at(-1)!.push(b); end = Math.max(end, b.x1) }
  return out
}

/** Harfin kaba eni, küçük harf boyuna göre. */
const span = (c: string): number => /[iıljtfIİ1!|'’.,:;()[\]\-]/.test(c) ? 0.5 : /[mwMWĞGOÖQ%&@DHNKUÜAVXY—]/.test(c) ? 1.4 : /\p{Lu}/u.test(c) ? 1.2 : 0.95
interface Spot { /** Harfin kendisi; bitişik harflerde payına düşen dilim. */ b: Box; /** Üstündeki işaretlerle birlikte. */ all: Box; whole: Box; alone: boolean }
interface Column { box: Box; all: Box; bits: Box[] }
/** Yüzde işareti: sol üstte ve sağ altta birer halka, arada bir çizgi. */
const percent = ({ all, bits }: Column, cap: number): boolean => bits.length > 2 && high(all) > cap * 0.8 && wide(all) > high(all) * 0.8 && bits.some((b) => b.y1 < mid(all.y0, all.y1) + high(all) * 0.15 && b.x1 < mid(all.x0, all.x1) + 2) && bits.some((b) => b.y0 > mid(all.y0, all.y1) - high(all) * 0.15 && b.x0 > mid(all.x0, all.x1) - 2)
/**
 * Tesseract harfleri birbirine değen sözcükte kutuları bir harf kaydırır. Harfler, soldan sağa lekelere enlerine,
 * boylarına ve satırın altına sarkmalarına göre yeniden dağıtılır. Tutarlı bir dağılım yoksa hiçbir şey verilmez.
 */
function align(symbols: Sign[], list: Box[], foot: number, cap: number, low: number): { own: (Spot | undefined)[]; loose: { at: number; col: Column }[]; cols: Map<Box, Column> } | null {
  const cols: Column[] = []
  for (const b of [...list].sort((a, c) => a.x0 - c.x0)) {
    const c = cols.at(-1)
    if (!c || Math.min(c.all.x1, b.x1) - Math.max(c.all.x0, b.x0) < 0.5 * Math.min(wide(c.all), wide(b))) { cols.push({ box: b, all: b, bits: [b] }); continue }
    c.bits.push(b)
    // Harfin üstündeki nokta gövdesinden sayılmaz.
    const [up, down] = c.box.y1 < b.y0 ? [c.box, b] : [b, c.box]
    c.box = up.y1 < down.y0 + 2 && high(up) < cap * 0.4 && high(down) > cap * 0.4 ? down : join2([c.box, b])
    c.all = join2([c.all, b])
  }
  // Yüzde işaretinin halkaları çizgisinden kopuktur; ayrı sütunlara düşse de tek işarettir.
  for (let i = 0; i < cols.length; i++) for (const k of [3, 2]) {
    const near = cols.slice(i, i + k)
    if (near.length < k || near.some((c, j) => j > 0 && c.all.x0 > near[j - 1].all.x1)) continue
    const all = join2(near.map((c) => c.all))
    const one: Column = { box: all, all, bits: near.flatMap((c) => c.bits) }
    if (one.bits.length === 3 && wide(all) < high(all) * 1.5 && percent(one, cap)) { cols.splice(i, k, one); break }
  }
  const [n, m] = [symbols.length, cols.length]
  if (!n || !m) return null
  const fit = (c: Box, from: number, to: number): number => {
    let [w, tall, hang, freeTop, freeLow] = [0, false, false, false, false]
    for (let i = from; i < to; i++) {
      const t = symbols[i].text
      w += span(t[0])
      if (/[tij]/.test(t)) freeTop = true; else if (/[\p{Lu}\dbdfhklß/()[\]'’"%&$?!]/u.test(t)) tall = true
      if (/[csÇŞ_JQ/]/.test(t)) freeLow = true; else if (HANGS.test(t)) hang = true
    }
    const top = foot - c.y0 > (low + cap) / 2
    const deep = c.y1 > foot + cap * 0.12
    return Math.abs(wide(c) / low - w) / (0.4 + w * 0.4) + (top !== tall && !(freeTop && top) ? 1 : 0) + (deep !== hang && !(freeLow && deep) ? 1 : 0)
  }
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity))
  const step = Array.from({ length: n + 1 }, () => new Int8Array(m + 1))
  cost[0][0] = 0
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const now = cost[i][j]
    if (now === Infinity) continue
    const go = (a: number, b: number, v: number, k: number): void => { if (now + v < cost[a][b]) { cost[a][b] = now + v; step[a][b] = k } }
    if (i < n) go(i + 1, j, 2.5, -1)
    if (j < m) { go(i, j + 1, 1.5, 0); for (let k = 1; k <= 4 && i + k <= n; k++) go(i + k, j + 1, fit(cols[j].box, i, i + k) + (k - 1) * 0.3, k) }
  }
  if (cost[n][m] > n * 0.9 + 1) return null
  const loose: { at: number; col: Column }[] = []
  const out: (Spot | undefined)[] = Array.from({ length: n }, () => undefined)
  for (let i = n, j = m; i || j;) {
    const k = step[i][j]
    if (k < 0) { i--; continue }
    j--
    const { box, all } = cols[j]
    if (k === 0) loose.push({ at: i, col: cols[j] })
    const each = symbols.slice(i - k, i).map((s) => span(s.text[0]))
    const sum = each.reduce((a, b) => a + b, 0)
    let x = 0
    for (let q = 0; q < k; q++) {
      const cutAt = (r: Box): Box => k === 1 ? r : { ...r, x0: Math.round(box.x0 + (wide(box) * x) / sum), x1: Math.round(box.x0 + (wide(box) * (x + each[q])) / sum) }
      out[i - k + q] = { b: cutAt(box), all: cutAt(all), whole: box, alone: k === 1 }
      x += each[q]
    }
    i -= k
  }
  return { own: out, loose, cols: new Map(cols.map((c) => [c.box, c])) }
}

export class Reader {
  private constructor(private api: Api, private core: Core, private langs: string) {}
  private second: Reader | undefined
  /** Tesseract nadiren tek bir parçayı okurken çöker. `asked`: son sorulan yer, `skip`: bu sayfada çökerten yerler. */
  private care = { asked: '', skip: new Set<string>() }
  private seen: Paper | undefined
  /** Okunan sayfa ve harfleri; üzerinde durulan satırın ölçüleri. */
  private page: { p: Paper; marks: Box[] } | undefined
  private rule: Rule | undefined
  /** Yalnızca Türkçe okuyan ikinci okuyucu; aynı bellekte durur, gerekince açılır. */
  private turkish(p: Paper): Reader {
    this.second ??= Reader.open(this.core, 'tur')
    this.second.care = this.care
    if (this.second.seen !== p) { this.second.load(p.gray, p.w, p.h); this.second.seen = p }
    return this.second
  }
  private static open(core: Core, langs: string): Reader {
    const api = new core.TessBaseAPI()
    if (api.Init(null, langs, 1) !== 0) throw new Error('Yazı tanıma başlatılamadı.')
    api.SetVariable('user_defined_dpi', '300')
    return new Reader(api, core, langs)
  }

  static async start(langs: string): Promise<Reader> {
    const dir = dirname(need.resolve('tesseract.js-core/package.json'))
    const make = need('tesseract.js-core/tesseract-core-simd-lstm') as (o: object) => Promise<Core>
    const core = await make({ wasmBinary: readFileSync(join(dir, 'tesseract-core-simd-lstm.wasm')), print: () => undefined, printErr: () => undefined })
    for (const l of langs.split('+')) {
      if (!['tur', 'eng'].includes(l)) throw new Error('Bu dil kurulu değil.')
      core.FS.writeFile(`./${l}.traineddata`, gunzipSync(readFileSync(join(dirname(need.resolve(`@tesseract.js-data/${l}/package.json`)), '4.0.0_best_int', `${l}.traineddata.gz`))))
    }
    return Reader.open(core, langs)
  }

  private load(gray: Uint8Array, w: number, h: number): void {
    this.core.FS.writeFile('/input', pgm(gray, w, h))
    if (this.api.SetImageFile(1, 0) === 1) throw new Error('Sayfa görüntüsü okunamadı.')
  }
  private json(): { bbox: Box; baseline: Box; words: Found[] }[] {
    this.api.Recognize(null)
    return ((JSON.parse(this.api.GetJSONText()) as Json).blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
  }

  /** `bare`: notlar ve form kutuları okunmaz. Eğri sayfa belgenin bu kopyasında düzeltilir. */
  async read(d: PdfDocument, page: number, o: { deskew: boolean; bare: boolean }): Promise<Read> {
    this.care.skip.clear()
    const turn = { angle: 0, done: !o.deskew }
    for (let left = 4; ; left--) {
      this.care.asked = ''
      try { return await this.attempt(d, page, o.bare, turn) } catch (e) {
        if ((e as Error).name !== 'RuntimeError' || !this.care.asked || !left) throw e
        // Çöken motora güvenilmez: yenisi açılır ve sayfa, o parça atlanarak baştan okunur.
        this.care.skip.add(this.care.asked)
        const { api, core } = await Reader.start(this.langs)
        Object.assign(this, { api, core, second: undefined })
      }
    }
  }
  private async attempt(d: PdfDocument, page: number, bare: boolean, turn: { angle: number; done: boolean }): Promise<Read> {
    const long = d.withPage(page, (p) => Math.max(d.m.FPDF_GetPageWidthF(p), d.m.FPDF_GetPageHeightF(p)))
    const dpi = Math.min(300, (5000 / long) * 72)
    const show = (): { pic: Pic; p: Paper; bars: Streak[]; marks: Box[] } => {
      const b = d.render(page, dpi / 72, true, false, bare)
      const pic = { data: b.data, w: b.width, h: b.height }
      const p = paper(pic)
      const bars = unline(p, pic, dpi)
      return { pic, p, bars, marks: undot(p, blobs(p, dpi), dpi) }
    }
    let { pic, p, bars, marks } = show()
    // Boş sayfada okunacak bir şey yoktur.
    let ink = 0
    for (let i = 0; i < p.gray.length && ink < 60; i++) if (p.gray[i] < INK) ink++
    if (ink < 60) return { angle: turn.angle, dpi, pic, lines: [], bars, marks }
    this.load(p.gray, p.w, p.h)
    this.api.SetPageSegMode(PAGE)
    if (!turn.done) {
      this.api.FindLines()
      let angle = (Math.atan(this.api.GetGradient()) * 180) / Math.PI
      if (!Number.isFinite(angle) || Math.abs(angle) < 0.25 || Math.abs(angle) > 15) angle = 0
      if (angle) { await d.edit({ type: 'straighten', page, angle }); ({ pic, p, bars, marks } = show()); this.load(p.gray, p.w, p.h) }
      Object.assign(turn, { angle, done: true })
    }
    const found = this.json()
    this.page = { p, marks }
    const lines = [...found.map((l) => this.refine(l, marks, p)), ...this.missed(found.flatMap((l) => l.words.map((w) => w.bbox)), marks)].filter((l) => l.words.length)
    this.digits(p, lines)
    return { angle: turn.angle, dpi, pic, lines, bars, marks }
  }

  /** Verilen yeri tek başına okur. `left` ve `right`, komşu harfler görünmesin diye bırakılan paydır. */
  private look(b: Box, mode: number, left = 6, right = 6): { baseline: Box; words: Found[] }[] {
    this.care.asked = [this.langs, mode, left, right, b.x0, b.y0, b.x1, b.y1].join()
    if (this.care.skip.has(this.care.asked)) return []
    this.api.SetPageSegMode(mode)
    this.api.SetRectangle(Math.max(0, b.x0 - left), Math.max(0, b.y0 - 6), wide(b) + left + right, high(b) + 12)
    const out = this.json()
    for (const l of out) for (const w of l.words) this.mend(w)
    return out
  }

  /**
   * İki dil birlikte okunurken İngilizce, Türkçe harfin işaretini görmezden gelip sözcüğü yine de güvenle okur (“göre” yerine “gore”).
   * Harfin üstünde nokta, altında çengel olup olmadığına görüntüden bakılır. Artı ve ayraçlar da biçiminden tanınır.
   */
  private mend(w: Found): void {
    if (!this.page || !this.rule) return
    const { p, marks } = this.page
    const { cap, low } = this.rule
    const reach = marks.filter((b) => b.x1 >= w.bbox.x0 - 2 && b.x0 <= w.bbox.x1 + 2 && b.y1 >= w.bbox.y0 - cap * 0.5 && b.y0 <= w.bbox.y1 + cap * 0.3)
    const inside = reach.filter((b) => within(w.bbox, mid(b.x0, b.x1), mid(b.y0, b.y1), 2))
    const feet = inside.filter((b) => high(b) > cap * 0.45).map((b) => b.y1)
    const guess = this.rule.foot(mid(w.bbox.x0, w.bbox.x1))
    const foot0 = feet.length > 2 && feet.filter((y) => Math.abs(y - guess) < cap * 0.15).length * 2 < feet.length ? middle(feet) : guess
    let found = align(w.symbols, inside, foot0, cap, low || cap * 0.68)
    // Kutusu kaymış sözcüğün ilk ya da son harfi dışarıda kalmış olabilir.
    for (const first of [true, false]) {
      if (!found || (first ? found.own[0] : found.own.at(-1))) continue
      const edge = first ? Math.min(...inside.map((b) => b.x0)) : Math.max(...inside.map((b) => b.x1))
      const more = marks.find((b) => !inside.includes(b) && high(b) > cap * 0.4 && Math.min(b.y1, w.bbox.y1) - Math.max(b.y0, w.bbox.y0) > high(b) * 0.7 && (first ? b.x1 < edge + 2 && edge - b.x1 < cap * 0.25 : b.x0 > edge - 2 && b.x0 - edge < cap * 0.25))
      if (!more) continue
      const next = align(w.symbols, [...inside, more], foot0, cap, low || cap * 0.68)
      if (next && next.own.filter((o) => !o).length < found.own.filter((o) => !o).length) { inside.push(more); found = next }
    }
    if (!found) return
    const { own, loose, cols } = found
    // Karşılığı görüntüde olmayan harf uydurulmuş, harfi olmayan leke atlanmıştır; sözcük yeniden okunur.
    const left = loose.filter((l) => high(l.col.all) > cap * 0.45).map((l) => l.col)
    if (own.some((o) => !o) || left.some((c) => !percent(c, cap))) w.confidence = Math.min(w.confidence, SURE - 1)
    w.symbols.forEach((s, i) => { if (own[i]) s.bbox = own[i].all })
    // Tesseract'ın sözcük kutusu da kayabilir; kenarda kalan harf silinmeyip iki kez görünürdü.
    if (own[0] && own.at(-1)) w.bbox = join2([...own.flatMap((o) => o ? [o.all] : []), ...left.map((c) => c.all)])
    const flat = w.symbols.flatMap((s, i) => own[i]?.alone && high(own[i].b) > cap * 0.45 && /\p{L}/u.test(s.text) && !HANGS.test(s.text) ? [own[i].b.y1] : [])
    const foot = flat.length > 1 ? middle(flat) : foot0
    let changed = false
    w.symbols.forEach((s, i) => {
      const twin = /[-–—'’"”]/.test(s.text) && /[-–—'’"”]/.test(w.symbols[i - 1]?.text ?? '')
      if (!own[i]) { if (twin) { s.text = ''; changed = true } return }
      const { b, alone } = own[i]
      let t = s.text
      if (/[4+t*†]/.test(t) && high(b) > cap * 0.4 && cross(p, b)) t = '+'
      // Yüzde işareti iki halka ve bir çizgidir.
      if (/\d/.test(t) && alone && percent(cols.get(b)!, cap)) t = '%'
      if (/[°*"”®]/.test(t) && high(b) < cap * 0.56 && wide(b) < high(b) * 0.7) t = '’'
      // Yan yana iki romen rakamı H sanılır.
      if (t === 'H' && alone && wide(b) < high(b) * 0.55) t = 'I'.repeat(1 + loose.filter((l) => Math.abs(l.at - i - 0.5) < 1 && high(l.col.all) > cap * 0.85 && wide(l.col.all) < high(l.col.all) * 0.55).length)
      // Tek çizgi ya da kesme işareti iki ayrı işaret diye okunmuşsa biri atılır.
      if (twin && !alone && own[i - 1]?.whole === own[i]!.whole) t = ''
      if (/[-–—]/.test(t) && alone && high(b) < cap * 0.25) t = wide(b) > cap * 1.15 ? '—' : wide(b) > cap * 0.62 ? '–' : '-'
      if (/[([]/.test(t) && high(b) > cap && wide(b) < high(b) * 0.5) t = square(p, b, true) ? '[' : '('
      if (/[)\]]/.test(t) && high(b) > cap && wide(b) < high(b) * 0.5) t = square(p, b, false) ? ']' : ')'
      if (this.langs.includes('tur')) {
        const tall = foot - b.y0
        const over = reach.filter((q) => q !== b && high(q) < 0.45 * cap && mid(q.x0, q.x1) > b.x0 - 1 && mid(q.x0, q.x1) < b.x1 + 1 && q.y1 < b.y0 + 2 && b.y0 - q.y1 < 0.35 * cap)
        const hook = (alone || !/[gjpqyçşğ,;()_]/.test(w.symbols.filter((_, k) => own[k]?.whole === own[i]?.whole).map((q) => q.text).join(''))) && b.y1 - foot > cap * 0.12 && b.y1 - foot < cap * 0.45
        if (hook && /[cCsS]/.test(t) && wide(b) < (/[cs]/.test(t) ? low || cap * 0.7 : cap) * 1.1 && !under(p, b, foot, cap)) t = { c: 'ç', C: 'Ç', s: 'ş', S: 'Ş' }[t] ?? t
        else if (/[ouOU]/.test(t) && (over.length === 2 || (over.length === 1 && wide(over[0]) > 2.2 * high(over[0]) && wide(over[0]) > 0.45 * wide(b)))) t = { o: 'ö', O: 'Ö', u: 'ü', U: 'Ü' }[t] ?? t
        else if (/[gG]/.test(t) && over.length === 1 && wide(over[0]) > 0.3 * wide(b)) t = t === 'g' ? 'ğ' : 'Ğ'
        else if (t === 'i' && alone && !dotted(p, b, cap) && low && tall > low * 0.8 && tall < low * 1.12 && low < cap * 0.85 && !reach.some((q) => q !== b && high(q) < 0.35 * cap && q.y1 < b.y0 + 2 && b.y0 - q.y1 < 0.5 * cap && q.x1 > Math.min(b.x0, s.bbox.x0) - 3 && q.x0 < Math.max(b.x1, s.bbox.x1) + 3)) t = 'ı'
        else if (t === 'ı' && alone && (over.length === 1 ? wide(over[0]) < 1.6 * high(over[0]) : !over.length && foot - b.y0 < cap * 0.85 && dotted(p, b, cap))) t = 'i'
        else if (t === 'I' && over.length === 1 && tall > cap * 0.8 && wide(over[0]) < 1.6 * high(over[0])) t = 'İ'
      }
      // Bitişik okunan “I.” büyük L sanılır; noktası ayrı bir lekedir.
      if (t === 'L' && wide(b) < high(b) * 0.55 && reach.some((q) => q.x0 > b.x1 && q.x1 < Math.min(b.x1 + cap * 0.45, w.symbols[i + 1]?.bbox.x0 ?? Infinity) && high(q) < 0.25 * cap && foot - q.y1 < 0.1 * cap)) t = 'I.'
      if (t !== s.text) { s.text = t; changed = true }
    })
    // Atlanan ondalık virgülü ve yüzde işareti yerine konur (soldan sağa sıra bozulmasın diye sondan başlanır).
    for (const { at, col } of loose) {
      const [a, z] = [w.symbols[at - 1], w.symbols[at]]
      const text = percent(col, cap) ? '%' : a && z && /\d/.test(a.text) && /\d/.test(z.text) && wide(col.all) < cap * 0.3 && high(col.all) < cap * 0.5 && foot - col.all.y0 < cap * 0.25 ? (col.all.y1 > foot + cap * 0.06 ? ',' : '.') : ''
      if (text) { w.symbols.splice(at, 0, { text, bbox: col.all, confidence: 90 }); changed = true }
    }
    // Bütün harfleri kesin okunan sözcük (K-10Fe’de, %34’tür), sözlükte olmadığı için düşük puan alır.
    if (w.symbols.every((s) => s.confidence > 93)) w.confidence = Math.max(w.confidence, SURE)
    if (!changed) return
    w.text = w.symbols.map((s) => s.text).join('')
    if (w.symbols.every((s) => s.confidence > 88)) w.confidence = Math.max(w.confidence, SURE)
  }

  /** Bir satırdaki emin olunamayan sözcükleri yeniden okur, üst simgeleri ayırır. */
  private refine(l: { baseline: Box; words: Found[] }, marks: Box[], p: Paper): Line {
    const blobsOf = (): Box[][] => l.words.map((w) => marks.filter((b) => within(w.bbox, mid(b.x0, b.x1), mid(b.y0, b.y1), 2)).sort((a, b) => a.x0 - b.x0))
    let own = blobsOf()
    const tall = own.flat().map(high).sort((a, b) => a - b)
    const symbols = l.words.flatMap((w, n) => w.symbols.map((s) => ({ s, b: own[n].find((q) => within(s.bbox, mid(q.x0, q.x1), mid(q.y0, q.y1)) && wide(q) < wide(s.bbox) * 1.6) })))
    const sizes = (like: RegExp): number[] => symbols.flatMap(({ s, b }) => b && like.test(s.text) && s.confidence > 90 ? [high(b)] : [])
    // Satırda uzun harf azsa boy, harflerin çoğundan değil büyük harf ve uzunlardan okunur.
    const large = sizes(/[A-HK-PR-Zbdhkl0-9]/)
    const most = tall[Math.floor(tall.length * 0.75)] ?? 0
    const cap = large.length > 2 ? Math.max(middle(large), most * 0.9) : most
    const { x0, y0, x1, y1 } = l.baseline
    const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0
    const out: Word[] = []
    const line = (x: number): number => y0 + slope * (x - x0)
    const small = sizes(/[acemnorsuvxzı]/).filter((h) => h > cap * 0.4)
    this.rule = { foot: line, cap, low: small.length > 2 ? middle(small) : 0 }
    if (cap) { for (const w of l.words) this.mend(w); own = blobsOf() }
    let last: Box | undefined
    l.words.forEach((w, n) => {
      const list = own[n]
      const asIs: Word = { text: w.text.trim(), conf: w.confidence, box: w.bbox }
      if (!list.length || !cap) { if (asIs.text) out.push(asIs); return }
      // Yan yana iki sütun tek satır sanılmışsa taban çizgisi şaşar; sözcüğün kendi harflerine bakılır.
      const said = (b: Box): Sign | undefined => w.symbols.find((s) => within(s.bbox, mid(b.x0, b.x1), mid(b.y0, b.y1)))
      const stands = (b: Box): boolean => high(b) > cap * 0.45 && !HANGS.test(said(b)?.text ?? '')
      const feet = list.filter(stands).map((b) => b.y1)
      const at = line(mid(w.bbox.x0, w.bbox.x1))
      const foot = feet.length > 2 && Math.abs(middle(feet) - at) > cap * 0.2 ? middle(feet) : at
      // Harfine değen üst simge ayrı parça değildir; soru işareti, yıldız gibi okunmuşsa yeri görüntüden ayrılır.
      for (const s of w.symbols.slice(1)) {
        if (!ODD.test(s.text)) continue
        const at = list.findIndex((b) => b.x0 < s.bbox.x0 - cap * 0.2 && b.x1 >= mid(s.bbox.x0, s.bbox.x1))
        if (at < 0) continue
        const top = inked(p, { x0: s.bbox.x0, y0: w.bbox.y0, x1: Math.min(s.bbox.x1, list[at].x1), y1: w.bbox.y1 })
        if (!top || foot - top.y1 < cap * 0.28) continue
        list.splice(at, 1, { ...list[at], x1: s.bbox.x0 - 1 }, top)
      }
      // Harfine değen alt simge de ayrılır: Bi₂.
      for (let i = 1; i < w.symbols.length; i++) {
        const [a, s] = [w.symbols[i - 1], w.symbols[i]]
        if (!/[\dsSzZ:>?]/.test(s.text) || !/\p{L}/u.test(a.text) || !/(?:^|[^\p{Ll}])\p{Lu}\p{Ll}?$/u.test(w.symbols.slice(0, i).map((q) => q.text).join(''))) continue
        const at = list.findIndex((b) => high(b) > cap * 0.45 && wide(b) > cap * 0.45 && b.x0 <= mid(a.bbox.x0, a.bbox.x1) && b.x1 >= mid(a.bbox.x0, a.bbox.x1) && (b.x1 > mid(s.bbox.x0, s.bbox.x1) || (/[iılt]/.test(a.text) && wide(b) > cap * 0.6)))
        if (at < 0) continue
        const b = list[at]
        // Kesim yeri, birleşme noktasındaki en az mürekkepli sütundur.
        let [cutAt, least] = [0, Infinity]
        for (let x = b.x0 + Math.round(wide(b) * 0.2); x < b.x1 - wide(b) * 0.25; x++) { let n = 0; for (let y = b.y0; y <= b.y1; y++) n += 255 - p.gray[y * p.w + x]; if (n < least) [cutAt, least] = [x, n] }
        const [left, right] = [inked(p, { ...b, x1: cutAt - 1 }), inked(p, { ...b, x0: cutAt })]
        if (!left || !right || high(right) > cap * 0.72 || high(left) < high(right)) continue
        list.splice(at, 1, left, right); a.bbox = { ...a.bbox, x1: cutAt - 1 }
        if (w.symbols[i + 1] && s.bbox.x0 > right.x1) w.symbols[i + 1].bbox = { ...w.symbols[i + 1].bbox, x0: s.bbox.x0 }
        s.bbox = right
        list.sort((q, r) => q.x0 - r.x0)
      }
      const lows = new Set<Sign>()
      const kinds = list.map((b, i): Kind => {
        const lift = foot - b.y1
        const before = i ? list[i - 1] : last
        const s = said(b)
        if (!before || b.x0 - before.x1 > cap * 0.45 || (s && s.confidence > 90 && /[^\P{L}sSzZ]/u.test(s.text)) || list.some((q) => q !== b && Math.min(q.x1, b.x1) - Math.max(q.x0, b.x0) > wide(b) * 0.3)) return 'text'
        // Çarpma noktası: iki harfin arasında, satırın ortasında duran küçük leke.
        // Yüksekliği yanındaki, tabana oturan harflere göre ölçülür; satırın tabanı şaşmışsa nokta çarpma sanılmasın.
        const beside = list.filter((q) => q !== b && stands(q)).sort((p, q) => Math.abs(p.x0 - b.x0) - Math.abs(q.x0 - b.x0))[0]
        const up = beside ? beside.y1 - b.y1 : 0
        if (i && list[i + 1] && !/^[)\]}.,;:]/.test(said(list[i + 1])?.text ?? '') && high(b) < cap * 0.3 && high(b) > cap * 0.07 && Math.abs(wide(b) - high(b)) < cap * 0.1 && up > cap * 0.2 && up < cap * 0.6) return 'dot'
        // Alt simge: tabana oturan ya da altına inen, küçük harften alçak, simge olabilecek işaret. Rakam olup olmadığına sonra bakılır.
        if (high(b) > cap * 0.36 && high(b) < cap * 0.72 && wide(b) < high(b) * 1.05 && lift < cap * 0.08 && foot - b.y0 < cap * 0.7 && foot - b.y0 > cap * 0.36 && (!s || s.confidence < 90 || /[^\p{L}]|[sSzZ]/u.test(s.text)) && !/[.,:;'’"”]/.test(high(b) < cap * 0.42 ? s?.text ?? '' : '') && b.x0 - before.x1 < cap * 0.25) {
          const next = list[i + 1] && said(list[i + 1])
          if ((lift < -cap * 0.1 || /(?:^|[^\p{Ll}])\p{Lu}\p{Ll}?$|[)\]]$/u.test(w.symbols.slice(0, s ? w.symbols.indexOf(s) : 0).map((q) => lows.has(q) ? '2' : q.text).join('').replace(/0/g, 'O'))) && !(next && /\p{Ll}/u.test(next.text) && next.confidence > 95 && !/s/.test(next.text) && list[i + 1].x0 - b.x1 < cap * 0.1)) { if (s) lows.add(s); return 'low' }
        }
        // Üst simge: satırdan yukarıda duran, önünde bitişik harf olan küçük işaret.
        return lift > cap * 0.28 && lift < cap && foot - b.y0 > cap * 0.8 && high(b) > cap * 0.36 && high(b) < cap * 0.85 && wide(b) < high(b) * 0.85 && !(/['’‘"“”`,]/.test(s?.text ?? '') && high(b) < cap * 0.5) ? 'up' : 'text'
      })
      // Üssün eksi işareti de üsle birlikte yükselir.
      list.forEach((b, i) => { if (i && kinds[i + 1] === 'up' && kinds[i] === 'text' && wide(b) > high(b) * 2 && foot - b.y1 > cap * 0.4 && list[i + 1].x0 - b.x1 < cap * 0.3) kinds[i] = 'up' })
      const runs: { kind: Kind; list: Box[]; box: Box }[] = []
      list.forEach((b, i) => { const r = runs.at(-1); if (r?.kind === kinds[i]) { r.list.push(b); r.box = join2(r.list) } else runs.push({ kind: kinds[i], list: [b], box: b }) })
      runs.forEach(({ kind, list: own, box }, i) => {
        const glue = i > 0 || (kind === 'up' && !!out.length)
        if (kind === 'low') { out.push({ text: '', was: w.symbols.filter((s) => own.some((b) => said(b) === s)).map((s) => s.text).join(''), conf: 0, box, low: true, glue }); return }
        if (kind !== 'text') { out.push({ text: kind === 'dot' ? '·' : '', conf: kind === 'dot' ? 95 : 0, box, up: kind === 'up', glue }); return }
        const odd = (s: Found['symbols'][number]): boolean => ODD.test(s.text) && runs[i + 1]?.kind === 'up' && s.bbox.x1 >= runs[i + 1].box.x0
        const inner = w.symbols.filter((s) => { const x = mid(s.bbox.x0, s.bbox.x1); return x >= box.x0 && x <= box.x1 && !odd(s) })
        // Üst simge, yanındaki harfi de yanlış okutmuş olabilir.
        if (runs[i + 1]?.kind === 'up' && own.length < 4 && w.symbols.some(odd)) for (const s of inner) s.confidence = Math.min(s.confidence, SURE - 1)
        // Simgeler sözcüğün güvenini düşürür; harfleri tek tek kesin okunmuşsa kalanı yeniden okunmaz.
        const sure = Math.min(100, ...inner.map((s) => s.confidence))
        const now: Word = runs.length > 1 ? { text: inner.map((s) => s.text).join('').trim(), conf: w.confidence < SURE && sure < 90 ? Math.min(w.confidence, sure) : sure, box } : asIs
        // Rakam alt simgeden sonra gelen yuvarlak, sıfır değil O harfidir: Fe₂O₃.
        if (now.text === '0' && runs[i - 1]?.kind === 'low') now.text = 'O'
        // Üst simgeyle eğik çizgi birlikte soru işareti sanılır: cm²/g.
        if (runs[i - 1]?.kind === 'up') now.text = now.text.replace(/^\?(?=\p{L})/u, '/')
        const left = runs[i - 1] ? Math.min(6, Math.max(1, box.x0 - runs[i - 1].box.x1 - 1)) : 6
        const right = runs[i + 1] ? Math.min(6, Math.max(1, runs[i + 1].box.x0 - box.x1 - 1)) : 6
        this.again(now, own, cap, left, right, p).forEach((q, k) => { if (q.text) out.push({ ...q, glue: k === 0 && glue, ...(feet.length > 2 && { foot: middle(feet) }) }) })
      })
      last = list.at(-1)
    })
    // Alt tire iki sözcüğün arasında, taban çizgisinin altında kalır ve hiç okunmaz; yanındaki harfe değebilir: V_su.
    for (let i = out.length - 1; cap && i > 0; i--) {
      const [a, b] = [out[i - 1], out[i]]
      if (b.box.x0 - a.box.x1 > cap * 1.4 || a.text.endsWith('_') || b.text.startsWith('_')) continue
      const [x0, x1] = [Math.round(a.box.x1 - cap * 0.25), Math.round(b.box.x0 + cap * 1.3)]
      const base = line(b.box.x0)
      let bar: Box | undefined
      for (let y = Math.round(base); y < Math.min(p.h, base + cap * 0.45); y++) for (let x = x0, from = x0; x <= x1 + 1; x++) {
        if (x <= x1 && p.gray[y * p.w + x] < INK) continue
        if (from > x0 && x <= x1 && x - from > cap * 0.4 && x - from < cap * 1.2 && !inked(p, { x0: from + 3, x1: x - 4, y0: Math.round(base - cap * 0.9), y1: Math.round(base - cap * 0.08) })) bar = bar ? join2([bar, { x0: from, x1: x - 1, y0: y, y1: y }]) : { x0: from, x1: x - 1, y0: y, y1: y }
        from = x + 1
      }
      // Sonraki parçayı boydan boya geçen çizgi alt tire değil, onun kendi çizgisidir.
      if (bar && high(bar) < cap * 0.2 && bar.x1 < b.box.x1) { b.glue = true; b.box = { ...b.box, x0: Math.max(b.box.x0, bar.x1 + 1) }; out.splice(i, 0, { text: '_', conf: 95, box: grow(bar), glue: true }) }
    }
    const sums = out.some((w) => /\d/.test(w.text) || w.up)
    for (const w of out) {
      // Tek başına dik çizgi, sayı geçen satırda birdir.
      if (sums && /^[|Il!\]]$/.test(w.text)) { w.text = '1'; w.conf = Math.max(w.conf, SURE) }
      if (this.langs.includes('tur')) w.text = w.text.replace(/^(?:1s[1ıi]|[ıi]s1)(?=[.,;:]?$)/, 'ısı')
      // İngiliz birimlerinin küçük L harfi büyük I sanılır.
      w.text = w.text.replace(/(^|[^\p{L}])Ib([fm]?)(?!\p{L})/gu, '$1lb$2')
    }
    return { baseline: l.baseline, words: out }
  }

  private again(now: Word, list: Box[], cap: number, left: number, right: number, p: Paper): Word[] {
    // Eşittir ve tire biçiminden tanınır; Türkçe harf takımında eşittir yoktur.
    if (stripes(p, list, cap) === 2) return [{ ...now, text: '=', conf: 96, box: grow(join2(list)) }]
    if (now.conf >= (LETTERS.test(now.text) && /[ıiIİ1]/.test(now.text) ? 93 : SURE) && now.text && !(BARS.test(now.text) && list.length > 1)) return [now]
    // Türkçe ı, i ve I, iki dil birlikte okunurken karışır; böyle sözcükte yalnızca Türkçeye sorulur.
    if (this.langs === 'tur+eng' && LETTERS.test(now.text) && /[ıiIİ1l|!]/.test(now.text) && now.text !== 'in' && !(now.text.length < 10 && /\/.*\p{Ll}/u.test(now.text))) {
      const own = this.turkish(p).look(join2(list), ONE, left, right).flatMap((l) => l.words)
      const [text, conf] = own.length === 1 ? [own[0].text.trim(), own[0].confidence] : ['', 0]
      // İki okuma yalnızca ı ve i ayrımında farklıysa Türkçesi doğrudur.
      if (text.length > 3 && alike(text) === alike(now.text)) return [{ ...now, text, conf: Math.max(now.conf, conf, SURE) }]
      if (conf > 60 && conf > now.conf - 15 && /\p{L}/u.test(text)) return [{ ...now, text, conf: Math.max(now.conf, conf) }]
    }
    const groups: Box[][] = []
    const whole = LETTERS.test(now.text) && now.text.length > 2
    for (const g of whole ? [list] : split(list, cap * 0.24)) {
      // Boşluksuz yazılmış eşittir de ayrı parçadır.
      const at = g.findIndex((b, i) => g[i + 1] && stripes(p, [b, g[i + 1]], cap) === 2)
      if (at < 0) groups.push(g); else groups.push(...[g.slice(0, at), g.slice(at, at + 2), g.slice(at + 2)].filter((x) => x.length))
    }
    const parts = groups.map((g, i): Word => {
      const box = join2(g)
      const n = stripes(p, g, cap)
      if (n === 2) return { text: '=', conf: 96, box: grow(box) }
      if (n === 1 && !/[~≈]/.test(now.text)) return { text: wide(box) < cap * 0.5 ? '-' : '–', conf: 90, box: grow(box) }
      const words = this.look(box, ONE, i ? 5 : left, i < groups.length - 1 ? 5 : right).flatMap((l) => l.words)
      return { text: words.map((x) => x.text).join('').trim(), conf: words.length ? Math.min(...words.map((x) => x.confidence)) : 0, box }
    }).filter((x) => x.text)
    // Yüzde işareti parçalara ayrılınca sıfır okunur.
    const lost = now.text.includes('%') && !parts.some((x) => x.text.includes('%'))
    if (parts.length && !lost && score(parts) > now.conf) return parts
    // Okunamayan dik çizgi biçimli tek harf; satırda sayı varsa bir sayılır.
    if (list.length === 1 && now.conf < 45 && wide(list[0]) < high(list[0]) * 0.5 && high(list[0]) > cap * 0.75) return [{ ...now, text: '|', conf: 45, box: list[0] }]
    if (groups.length > 1) {
      const row = this.look(join2(list), ROW, left, right).flatMap((l) => l.words).map((x): Word => ({ text: x.text.trim(), conf: x.confidence, box: x.bbox })).filter((x) => x.text)
      if (row.length && (!now.text.includes('%') || row.some((x) => x.text.includes('%'))) && score(row) > now.conf) return row
    }
    return [now]
  }

  /** Hiçbir sözcüğün altında kalmayan mürekkep: sayfa düzeni yüzünden atlanmış yazılar. */
  private missed(known: Box[], marks: Box[]): Line[] {
    const free = marks.filter((b) => !known.some((k) => within(k, mid(b.x0, b.x1), mid(b.y0, b.y1), 3)))
    const sizes = marks.map(high).sort((a, b) => a - b)
    const usual = sizes[sizes.length >> 1] ?? 0
    const rows: Box[][] = []
    for (const b of free.filter((x) => high(x) > usual * 0.5 && high(x) < usual * 6).sort((a, c) => a.x0 - c.x0)) {
      const row = rows.find((r) => { const e = r.at(-1)!; return b.x0 - e.x1 < 1.5 * Math.max(high(e), high(b)) && Math.min(b.y1, e.y1) - Math.max(b.y0, e.y0) > 0.4 * Math.min(high(b), high(e)) })
      if (row) row.push(b); else rows.push([b])
    }
    return rows.sort((a, b) => b.length - a.length).slice(0, 60).flatMap((r) => this.look(join2(r), ROW).map((l): Line => ({
      baseline: l.baseline,
      // Çizim ve leke de buraya düşer; yalnızca açıkça okunan alınır.
      words: l.words.filter((w) => /[\p{L}\p{N}]/u.test(w.text) && w.confidence > (w.text.trim().length > 1 ? 70 : 85)).map((w) => ({ text: w.text.trim(), conf: w.confidence, box: w.bbox }))
    })))
  }

  /** Üst ve alt simgeler küçük olduğu için cümle içinde yanlış okunur. Aynı görünenler büyütülüp yan yana dizilir, yalnızca rakam olarak okunur; çoğunluk ne okunduysa hepsi odur. */
  private digits(p: Paper, lines: Line[]): void {
    const H = 34
    type Look = { w: Word; n: number; pic: Uint8Array; seen: Uint8Array }
    const kinds: Look[][] = []
    for (const w of lines.flatMap((l) => l.words.filter((x) => (x.up || x.low) && x.box.x1 > x.box.x0 && x.box.y1 > x.box.y0))) {
      const k = H / high(w.box)
      const n = Math.ceil(wide(w.box) * k)
      const pic = new Uint8Array(n * H)
      for (let y = 0; y < H; y++) for (let x = 0; x < n; x++) {
        const [sx, sy] = [Math.min(p.w - 2, w.box.x0 + x / k), Math.min(p.h - 2, w.box.y0 + y / k)]
        const [ix, iy] = [Math.floor(sx), Math.floor(sy)]
        const [fx, fy, o] = [sx - ix, sy - iy, iy * p.w + ix]
        pic[y * n + x] = (p.gray[o] * (1 - fx) + p.gray[o + 1] * fx) * (1 - fy) + (p.gray[o + p.w] * (1 - fx) + p.gray[o + p.w + 1] * fx) * fy
      }
      const seen = new Uint8Array(140)
      for (let y = 0; y < 14; y++) for (let x = 0; x < 10; x++) { let [v, c] = [0, 0]; for (let j = Math.floor((y * H) / 14); j < ((y + 1) * H) / 14; j++) for (let i = Math.floor((x * n) / 10); i < ((x + 1) * n) / 10; i++) { v += pic[j * n + i]; c++ } seen[y * 10 + x] = v / c }
      const kind = kinds.find(([q]) => Math.abs(q.n - n) < H * 0.15 && q.seen.reduce((t, v, i) => t + Math.abs(v - seen[i]), 0) / 140 < 26)
      if (kind) kind.push({ w, n, pic, seen }); else kinds.push([{ w, n, pic, seen }])
    }
    this.care.asked = ''
    this.api.SetPageSegMode(ROW)
    for (const kind of kinds.slice(0, 80)) {
      const row = Array.from({ length: Math.max(3, Math.min(6, kind.length)) }, (_, i) => kind[i % kind.length])
      const [gap, edge] = [14, 40]
      const W = row.reduce((t, g) => t + g.n + gap, edge * 2)
      const sheet = new Uint8Array(W * (H + 40)).fill(255)
      let at = edge
      const spots = row.map((g) => { for (let y = 0; y < H; y++) sheet.set(g.pic.subarray(y * g.n, (y + 1) * g.n), (y + 20) * W + at); at += g.n + gap; return { x0: at - g.n - gap * 1.5, x1: at - gap / 2 } })
      this.load(sheet, W, H + 40)
      const take = (chars: string): [string, number] => {
        this.api.SetVariable('tessedit_char_whitelist', chars)
        const all = this.json().flatMap((l) => l.words.flatMap((w) => w.symbols))
        const said = spots.map((s) => all.filter((c) => { const x = mid(c.bbox.x0, c.bbox.x1); return x >= s.x0 && x < s.x1 })).map((own) => ({ text: own.map((c) => c.text).join(''), conf: own.length ? Math.min(...own.map((c) => c.confidence)) : 0 }))
        const best = said.map((x) => x.text).sort((a, b) => said.filter((x) => x.text === b).length - said.filter((x) => x.text === a).length)[0]
        const same = said.filter((x) => x.text === best)
        return same.length * 2 > said.length ? [best, middle(same.map((x) => x.conf))] : ['', 0]
      }
      const [text, conf] = take('0123456789-')
      // Alt simge sanılan küçük harf de olabilir (Os, V_su); serbest okununca da rakam çıkmalı.
      const real = conf >= 70 && /^\d+$/.test(text) && (!kind.some((g) => g.w.low) || /\d/.test(take('')[0]))
      for (const { w } of kind) if (w.low && !real) {
        w.low = false
        // İşaret olarak okunmuş simge rakam da çıkmadıysa uydurulmaz, görüntüde kalır.
        w.text = /^[\p{L}\d]+$/u.test(w.was ?? '') ? w.was! : conf > 45 && /^\d+$/.test(text) ? text : ''
        w.conf = 60
      } else { w.text = text; w.conf = conf }
    }
    this.api.SetVariable('tessedit_char_whitelist', '')
    // Emin olunamayan üst simge yanlış yazılacağına görüntü olarak kalır.
    for (const l of lines) l.words = l.words.filter((w) => w.text && !(w.up && w.conf < 70))
  }
}
