/** Taranmış sayfayı düzenlenebilir yapmak için: sözcükler tanınır; yazı tipi, boyutu, kalınlığı ve rengi görüntüden kestirilir. */
import type { Color, LiftRule, LiftWord, Rect } from '../shared/types'
import { face, families } from '../engine/families'
import { subset } from '../engine/subset'
import { liftPicture } from '../engine/blocks'
import type { PdfDocument } from '../engine/pdf-document'
import { formulas } from './formula'
import type { Env } from './jobs'
import { using } from './jobs'
import { Reader } from './reader'
import type { Pic } from './scan-image'

/** `picture`: yazıları silinmiş sayfa görüntüsü. `formulas`: görüntü olarak bırakılan formül sayısı. */
export interface LiftPage { formulas: number; page: number; dpi: number; angle: number; words: LiftWord[]; rules: LiftRule[]; confidence: number; skipped: number; picture: Uint8Array }
/** Okunmuş ama yazı tipi henüz seçilmemiş sayfa. `votes`: yazı tiplerinin bu sayfaya uyumsuzluğu. */
export interface RawPage { formulas: number; page: number; dpi: number; angle: number; raw: Raw[]; rules: LiftRule[]; confidence: number; skipped: number; votes: [string, number][] }
export const scannedPages = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> => using(env.m, bytes, password, (d) => pages.filter((p) => d.editPage(p).scanned))

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1] ?? 0 }
interface Glyph { w: number; a: number; l: number; r: number; t: number }
export interface Metric { width(t: string): number; /** Harflerin mürekkep alanı (em kare). */ area(t: string): number; /** Taban çizgisinin üstündeki boy. */ top(t: string): number; /** İlk harfin solundaki boşluk. */ left(t: string): number; /** Mürekkebin kapladığı en. */ ink(t: string): number }
/** Harflerin genişliği ve çizim alanı, yazı tipinin kendisinden okunur. */
function metric(d: PdfDocument, family: string, bold: boolean, cache: Map<string, Metric>): Metric {
  const key = `${family} ${bold}`
  const known = cache.get(key)
  if (known) return known
  const { m } = d
  const f = face(family, bold, false)
  const data = subset(f.bytes, [...Array.from({ length: 0x250 }, (_, i) => i), 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022].filter((c) => c > 32 && f.has(c)))
  const font = d.withBytes(data, (p) => m.FPDFText_LoadFont(d.doc, p, data.length, 2, true))
  const letters = new Map<string, Glyph>()
  const of = (c: string): Glyph => {
    let v = letters.get(c)
    if (v) return v
    const code = c.codePointAt(0)!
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
    const [xs, ys] = [pts.map((p) => p[1]), pts.map((p) => p[2])]
    v = { w, a: Math.abs(a), l: pts.length ? Math.min(...xs) : 0, r: pts.length ? w - Math.max(...xs) : 0, t: pts.length ? Math.max(...ys) : 0 }
    letters.set(c, v)
    return v
  }
  const sum = (t: string, k: 'w' | 'a'): number => [...t].reduce((n, c) => n + of(c)[k], 0)
  const ends = (t: string): [Glyph, Glyph] => { const c = [...t]; return [of(c[0]), of(c.at(-1)!)] }
  const out: Metric = { width: (t) => sum(t, 'w'), area: (t) => sum(t, 'a'), top: (t) => Math.max(...[...t].map((c) => of(c).t)), left: (t) => ends(t)[0].l, ink: (t) => { const [a, b] = ends(t); return Math.max(0.05, sum(t, 'w') - a.l - b.r) } }
  cache.set(key, out)
  return out
}
/** Bu güvenin üstünde okunan renkli satır el yazısı sayılmaz. */
const SURE = 88
const HANGS = /[gjpqyçşÇŞğ,;()/@Q|\[\]{}_$]/
export interface Raw { text: string; conf: number; ink: Rect; /** Görüntüden silinecek yer: soluk kenar harfleri ölçüye girmez ama silinir. */ cover: Rect; /** Sözcüğe bitişik üst ve alt simgeler. */ ups?: { text: string; ink: Rect }[]; base: number; line: number; area: number; slant: number; color: Color }
const light = (p: Pic, o: number): number => p.data[o] * 0.3 + p.data[o + 1] * 0.59 + p.data[o + 2] * 0.11

/** Sözcüğün gerçek sınırları, rengi, mürekkep alanı ve eğikliği. */
function look(p: Pic, b: { x0: number; y0: number; x1: number; y1: number }): { area: number; slant: number; color: Color; box: typeof b } | null {
  const [x0, y0, x1, y1] = [Math.max(0, b.x0), Math.max(0, b.y0), Math.min(p.w - 1, b.x1), Math.min(p.h - 1, b.y1)]
  let [lo, hi] = [255, 0]
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const l = light(p, (y * p.w + x) * 4); lo = Math.min(lo, l); hi = Math.max(hi, l) }
  // Zemin sözcüğün çevresinden okunur; kalın ve sıkışık harflerde içeride mürekkep zeminden çok olabilir.
  const bins = new Uint32Array(33)
  const ring = (x: number, y: number): void => { if (x >= 0 && y >= 0 && x < p.w && y < p.h) bins[light(p, (y * p.w + x) * 4) >> 3]++ }
  for (let x = x0 - 3; x <= x1 + 3; x++) for (const y of [y0 - 3, y0 - 2, y1 + 2, y1 + 3]) ring(x, y)
  for (let y = y0; y <= y1; y++) for (const x of [x0 - 3, x0 - 2, x1 + 2, x1 + 3]) ring(x, y)
  if (hi - lo < 40) return null
  let ground = bins.indexOf(Math.max(...bins)) * 8 + 4
  // Dar şeritte çevre şeridin dışına, dar okunmuş kutuda ise harflerin üstüne düşer. Çevre kararsızsa sözcüğe en yakın düz satır zemindir.
  const near = bins.reduce((n, v, i) => n + (Math.abs(i * 8 + 4 - ground) <= 16 ? v : 0), 0)
  if (near < 0.7 * bins.reduce((n, v) => n + v, 0)) {
    const plain = (y: number): number | null => {
      const row: number[] = []
      for (let x = x0; x <= x1; x++) row.push(light(p, (y * p.w + x) * 4))
      const mid = median(row)
      return Math.min(Math.abs(mid - lo), Math.abs(mid - hi)) < 24 && row.filter((l) => Math.abs(l - mid) < 16).length > row.length * 0.9 ? mid : null
    }
    const [mid, reach] = [(y0 + y1) >> 1, y1 - y0]
    for (let i = 0; i <= reach; i++) {
      const found = [mid - i, mid + i].filter((y) => y >= 0 && y < p.h).map(plain).find((l) => l !== null)
      if (found !== undefined && found !== null) { ground = found; break }
    }
  }
  const dark = ground > (lo + hi) / 2
  const cut = dark ? (lo + ground) / 2 : (hi + ground) / 2
  const px: { o: number; x: number; y: number; l: number }[] = []
  const box = { x0: x1, y0: y1, x1: x0, y1: y0 }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const o = (y * p.w + x) * 4
    const l = light(p, o)
    if (dark ? l < cut : l > cut) { px.push({ o, x, y, l }); box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x); box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y) }
  }
  if (px.length < 4) return null
  px.sort((a, c) => (a.l - c.l) * (dark ? 1 : -1))
  const core = px.slice(0, Math.max(1, px.length >> 1))
  const full = core[core.length >> 2].l
  let area = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) area += Math.min(1, Math.max(0, (ground - light(p, (y * p.w + x) * 4)) / (ground - full || 1) - 0.08))
  // Dik çizgiler, doğru eğiklikte üst üste toplanınca en keskin izi verir.
  const sharp = (s: number): number => { const bin = new Map<number, number>(); for (const q of px) { const c = Math.round(q.x + (q.y - box.y0) * s); bin.set(c, (bin.get(c) ?? 0) + 1) } return [...bin.values()].reduce((n, v) => n + v * v, 0) }
  return { area, slant: sharp(0.2) / sharp(0), color: [0, 1, 2].map((i) => median(core.map((q) => p.data[q.o + i]))) as Color, box }
}

const fonts = (): string[] => { const have = families(); const list = ['Arial', 'Times New Roman', 'Calibri', 'Verdana'].filter((f) => have.includes(f)); return list.length ? list : [have[0]] }

/** Birinci adım: sayfadaki sözcükler okunur, her birinin yeri ve rengi görüntüden alınır. */
export async function liftRead(reader: Reader, d: PdfDocument, page: number, cache: Map<string, Metric>): Promise<RawPage> {
  const { angle, dpi, pic, lines, bars, marks } = await reader.read(d, page, { deskew: true, bare: true })
  const k = 72 / dpi
  const raw: Raw[] = []
  let [line, skipped] = [0, 0]
  for (const l of lines) {
    line++
    const { x0, y0, x1, y1 } = l.baseline
    const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0
    const plain = l.words.filter((w) => !w.up && !w.low)
    const mean = plain.reduce((s, w) => s + w.conf, 0) / Math.max(1, plain.length)
    const from = raw.length
    let host: Raw | undefined
    for (const w of l.words) {
      if (w.up || w.low) {
        // Taşıyan sözcük görüntüde kaldıysa üst simgesi de kalır.
        if (host) (host.ups ??= []).push({ text: w.text, ink: { x: w.box.x0 * k, y: w.box.y0 * k, w: (w.box.x1 - w.box.x0 + 1) * k, h: (w.box.y1 - w.box.y0 + 1) * k } }); else skipped++
        continue
      }
      host = undefined
      let { text, conf } = w
      if (!text) continue
      const seen = look(pic, w.box)
      // Telefon numarasının başındaki artı, küçük yazıda yıldız sanılır.
      if (/^\*\d{10,13}$/.test(text)) text = `+${text.slice(1)}`
      // Yuvarlak madde işareti çoğunlukla “e” ya da “o” diye okunur; içi dolu olduğundan ayırt edilir.
      if (seen && w === l.words[0] && l.words.length > 1 && /^[eo©®«»¢*·°.]$/.test(text)) {
        const [bw, bh] = [seen.box.x1 - seen.box.x0 + 1, seen.box.y1 - seen.box.y0 + 1]
        if (Math.abs(bw - bh) < 0.25 * bh && seen.area > 0.62 * bw * bh && bh > 5 && y0 - seen.box.y1 > bh * 0.15) { text = '•'; conf = 95 }
      }
      // Okunduğu kesin olmayan parça, çizgi ya da leke görüntü olarak kalır.
      if (!seen || conf < 45 || mean < 50 || (!/[\p{L}\p{N}]/u.test(text) && (conf < 80 || !/^[-–—•·.,:;/&()%+=*"'“”‘’°<>_]+$/.test(text)))) { skipped++; continue }
      const base = w.foot ?? y0 + slope * ((w.box.x0 + w.box.x1) / 2 - x0)
      const [cx, cy] = [Math.min(seen.box.x0, w.box.x0), Math.min(seen.box.y0, w.box.y0)]
      host = { text, conf, line, cover: { x: cx * k, y: cy * k, w: (Math.max(seen.box.x1, w.box.x1) - cx + 1) * k, h: (Math.max(seen.box.y1, w.box.y1) - cy + 1) * k }, base: base * k, area: seen.area * k * k, slant: seen.slant, color: seen.color, ink: { x: seen.box.x0 * k, y: seen.box.y0 * k, w: (seen.box.x1 - seen.box.x0 + 1) * k, h: (seen.box.y1 - seen.box.y0 + 1) * k } }
      raw.push(host)
    }
    // Aynı yer iki kez okunduysa daha emin olunan kalır.
    for (let i = raw.length - 1; i >= from; i--) {
      const a = raw[i].ink
      const twin = raw.findIndex((r, j) => j < i && Math.min(a.x + a.w, r.ink.x + r.ink.w) - Math.max(a.x, r.ink.x) > 0.4 * Math.min(a.w, r.ink.w) && Math.min(a.y + a.h, r.ink.y + r.ink.h) - Math.max(a.y, r.ink.y) > 0.4 * Math.min(a.h, r.ink.h))
      if (twin >= 0) { if (raw[twin].conf < raw[i].conf) { const id = raw[twin].line; raw[twin] = { ...raw[i], line: id } } raw.splice(i, 1) }
    }
    // Çoğu okunamayan satır el yazısı ya da imzadır; içinden tek sözcük çekilip alınmaz.
    const size = (v: { text: string }[]): number => v.reduce((s, w) => s + w.text.trim().length, 0)
    const own = raw.slice(from)
    // Renkli kalemle yazılmış, tam okunamayan satır da el yazısıdır.
    const inked = own.length > 0 && median(own.map((w) => Math.max(...w.color) - Math.min(...w.color))) > 45 && (own.length < plain.length || own.some((w) => w.conf < 80)) && mean < SURE
    if (own.length && (inked || size(own) < size(plain) * 0.5)) { skipped += raw.length - from; raw.length = from }
  }
  const at = (b: { x0: number; y0: number; x1: number; y1: number }): Rect => ({ x: b.x0 * k, y: b.y0 * k, w: (b.x1 - b.x0 + 1) * k, h: (b.y1 - b.y0 + 1) * k })
  const streaks = (down: boolean): { at: number; a: number; b: number }[] => bars.filter((b) => b.down === down).map((b) => ({ at: b.at * k, a: b.a * k, b: b.b * k }))
  const zones = formulas(raw.map((w) => ({ ...w, sure: w.conf > 84 })), marks.map(at), streaks(false), streaks(true))
  const inside = (x: number, y: number): boolean => zones.some((z) => x > z.x - 1 && x < z.x + z.w + 1 && y > z.y - 1 && y < z.y + z.h + 1)
  if (zones.length) raw.splice(0, raw.length, ...raw.filter((w) => !inside(w.ink.x + w.ink.w / 2, w.ink.y + w.ink.h / 2)))
  // Grafik ızgarası gibi yüzlerce çizgide yalnızca uzunlar alınır.
  const rules = bars.filter((b) => b.down || !inside(((b.a + b.b) / 2) * k, b.at * k)).sort((a, b) => b.b - b.a - a.b + a.a).slice(0, 300).map((r): LiftRule => ({ ...r, at: r.at * k, a: r.a * k, b: r.b * k, thick: Math.max(0.3, r.thick * k) }))
  const votes = fonts().map((f): [string, number] => [f, misfit(raw, metric(d, f, false, cache), metric(d, f, true, cache))])
  return { page, formulas: zones.length, dpi: Math.min(200, dpi), angle, raw, rules, skipped, votes, confidence: raw.length ? raw.reduce((a, b) => a + b.conf, 0) / raw.length : 0 }
}
/** Belge çoğunlukla tek yazı tipiyle yazılır; çok yazılı sayfaların sözü daha ağırdır. */
export function commonFont(pages: { votes: RawPage['votes']; raw: { length: number } }[]): string {
  const sum = new Map<string, number>()
  for (const p of pages) for (const [f, v] of p.votes) sum.set(f, (sum.get(f) ?? 0) + v * p.raw.length)
  return [...sum].sort((a, b) => a[1] - b[1])[0]?.[0] ?? 'Arial'
}
/** İkinci adım: yazı tipi, boyut ve kalınlık seçilir; yazısı silinmiş görüntü hazırlanır. */
export async function liftDraw(d: PdfDocument, p: RawPage, common: string, cache: Map<string, Metric>): Promise<LiftPage> {
  const { raw, votes, ...rest } = p
  // Sayfanın kendi sonucu belirgin üstün değilse belgeninki alınır.
  const best = [...votes].sort((a, b) => a[1] - b[1])[0]
  const family = best[1] < (votes.find((x) => x[0] === common)?.[1] ?? Infinity) * 0.8 ? best[0] : common
  const { words, left } = fitWords(raw, metric(d, family, false, cache), metric(d, family, true, cache), family)
  if (p.angle) await d.edit({ type: 'straighten', page: p.page, angle: p.angle })
  return { ...rest, words, skipped: p.skipped + left, picture: words.length ? liftPicture(d, p.page, p.dpi, words) : new Uint8Array() }
}

export async function readScan(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string): Promise<LiftPage[]> {
  const reader = await Reader.start(langs)
  const cache = new Map<string, Metric>()
  const list = await using(env.m, bytes, password, async (d) => {
    const out: RawPage[] = []
    for (const [n, page] of pages.entries()) { env.progress(`${page + 1}. sayfa çevriliyor`, (100 * n) / pages.length); out.push(await liftRead(reader, d, page, cache)) }
    return out
  })
  const common = commonFont(list)
  return using(env.m, bytes, password, async (d) => { cache.clear(); const out: LiftPage[] = []; for (const p of list) out.push(await liftDraw(d, p, common, cache)); return out })
}

const WORD = /[\p{L}\p{N}]/u
/** `across`: enine göre boy; tek tek noktalarla ölçülen yükseklikten daha incedir. */
interface Part { list: Raw[]; own: number; size: number; across: number }
/** Yan yana duran ama ayrı boydaki, ayrı satırdaki ya da aralarında geniş boşluk olan parçalar ayrı ele alınır. */
function parts(raw: Raw[], m: Metric): Part[] {
  const out: Part[] = []
  for (const id of new Set(raw.map((r) => r.line))) {
    let now: Raw[] = []
    const all: Raw[][] = []
    for (const w of raw.filter((r) => r.line === id)) {
      const p = now.at(-1)
      const h = p ? Math.min(Math.max(p.ink.h, median(now.map((x) => x.ink.h))), Math.max(w.ink.h, 4)) : 0
      if (p && (w.ink.x - p.ink.x - p.ink.w > h * 3 || (WORD.test(w.text) && WORD.test(p.text) && Math.min(w.ink.y + w.ink.h, p.ink.y + p.ink.h) - Math.max(w.ink.y, p.ink.y) < h * 0.3))) { all.push(now); now = [] }
      now.push(w)
    }
    all.push(now)
    for (const list of all) {
      // Taban çizgisi, altına sarkan harfi olmayan sözcüklerin altıdır.
      const flat = list.filter((w) => WORD.test(w.text) && !HANGS.test(w.text)).map((w) => w.ink.y + w.ink.h)
      const own = flat.length ? median(flat) : median(list.map((w) => w.base))
      const heights = list.filter((w) => WORD.test(w.text) && own - w.ink.y > 0).map((w) => (own - w.ink.y) / m.top(w.text))
      const across = list.reduce((n, w) => n + w.ink.w, 0) / list.reduce((n, w) => n + m.ink(w.text), 0)
      // Harfin bulanık kenarı boyu bir parça büyük gösterir.
      let size = heights.length ? median(heights) * 0.97 : across
      // Boy ile en birbirini tutmuyorsa (leke, çizgi) enine güvenilir.
      if (size > across * 1.5) size = across
      out.push({ list, own, size, across })
    }
  }
  return out
}
/** Yazı tipi: sözcük genişliklerinin beklenene oranı ne kadar oynuyor. Doğru tipte bütün sözcükler aynı orandadır. */
function misfit(raw: Raw[], plain: Metric, bold: Metric): number {
  const long = parts(raw, plain).flatMap((p) => p.list.filter((w) => w.text.length > 3).map((w) => ({ w, size: p.size })))
  if (!long.length) return 1
  return Math.min(...[plain, bold].map((m) => {
    const ratio = long.map(({ w, size }) => Math.log(w.ink.w / (m.ink(w.text) * size)))
    const mid = median(ratio)
    return median(ratio.map((r) => Math.abs(r - mid))) + Math.abs(mid) * 0.1
  }))
}

/** Yerine sığmayan ya da yerini doldurmayan metin yanlış okunmuştur (8.2 yerine 857); yanlış yazılacağına görüntüde kalır. */
export function misread(raw: Raw[], m: Metric): Raw[] {
  const all = parts(raw, m).flatMap((p) => p.list.filter((w) => WORD.test(w.text)).map((w) => ({ w, tall: w.cover.h / (m.top(w.text) * p.size), size: p.size, fit: Math.log(w.ink.w / (m.ink(w.text) * p.size)), number: /^\d[\d.,]+\d$/.test(w.text) })))
  const usual = median(all.filter((x) => x.w.text.length > 3).map((x) => x.fit))
  // Rakamların eni birbirine eşittir; bir rakamlık fark bile belli olur.
  const numbers = all.filter((x) => x.number)
  const size = median(numbers.map((x) => x.size))
  // Tek sayının boyu bir noktayla oynar; aynı boydakiler ortak boyla ölçülür.
  for (const x of numbers) if (Math.abs(Math.log(x.size / size)) < 0.15) x.fit += Math.log(x.size / size)
  const digits = numbers.length > 7 ? median(numbers.map((x) => x.fit)) : null
  return all.filter((x) => x.tall < 0.6 || x.w.cover.h < 2 || Math.abs(x.fit - usual) > 0.55 || (x.number && digits !== null && Math.abs(x.fit - digits) > 0.11)).map((x) => x.w)
}
function fitWords(raw: Raw[], plain: Metric, bold: Metric, family: string): { words: LiftWord[]; left: number } {
  // İki satır birbirine karışmışsa sözcük boyundan belli olur; görüntü olarak kalır.
  const mixed = new Set(parts(raw, plain).flatMap((p) => p.list.filter((w) => w.ink.h > p.size * 1.45)))
  for (const w of misread(raw, plain)) mixed.add(w)
  const every = parts(raw.filter((w) => !mixed.has(w)), plain)
  if (!every.length) return { words: [], left: mixed.size }
  const body = median(every.flatMap((p) => p.list.map(() => p.size)))
  // Harfleri açılmış ya da kendine özgü biçimli iri yazı çoğunlukla logodur; görüntü olarak kalır.
  const logo = (p: Part): boolean => {
    if (p.size > body * 1.35 && p.list.length === 1 && p.list[0].text.length < 6 && p.list[0].conf < 85) return true
    const letters = p.list.reduce((n, w) => n + w.text.length, 0)
    const ratio = p.list.reduce((n, w) => n + w.ink.w, 0) / (p.list.reduce((n, w) => n + plain.ink(w.text), 0) * p.size)
    const inked = median(p.list.map((w) => Math.max(...w.color) - Math.min(...w.color))) > 45
    if (inked && p.size > body * 1.35 && Math.abs(Math.log(ratio)) > 0.2) return true
    return p.size > body * 1.35 && (ratio > 1.4 || ratio < 0.6 || letters < 3)
  }
  const info = every.filter((p) => !logo(p))
  const left = mixed.size + every.reduce((n, p) => n + p.list.length, 0) - info.reduce((n, p) => n + p.list.length, 0)
  // Birbirine yakın boyutlar aynı boyuttur; satırdan satıra oynayan ölçü tek değere iner.
  const groups: { sizes: number[]; items: Part[] }[] = []
  for (const l of [...info].sort((a, b) => a.size - b.size)) {
    const g = groups.at(-1)
    if (g && l.size < median(g.sizes) * 1.12) { g.sizes.push(...l.list.map(() => l.size)); g.items.push(l) } else groups.push({ sizes: l.list.map(() => l.size), items: [l] })
  }
  // Yükseklik bir noktanın payıyla yuvarlanır (12 punto 11,6 çıkar); en de aynı boyu gösteriyorsa ondan okunur.
  const sizeIn = (g: typeof groups[number]): number => { const [tall, across] = [median(g.sizes), median(g.items.flatMap((l) => l.list.map(() => l.across)))]; return Math.max(3, Math.round((Math.abs(Math.log(across / tall)) < 0.05 ? across : tall) * 2) / 2) }
  const sizeOf = new Map(groups.flatMap((g) => g.items.map((l) => [l, sizeIn(g)] as const)))
  // Leke yüzünden boyu yanlış ölçülen satır: eni, sayfadaki başka bir boyutla daha iyi tutuyorsa o boyuttadır.
  const common = groups.filter((g) => g.sizes.length > 4).map(sizeIn)
  for (const l of info) {
    const wide = [plain, bold].map((m) => l.list.reduce((n, w) => n + w.ink.w, 0) / l.list.reduce((n, w) => n + m.ink(w.text), 0))
    const off = (size: number): number => Math.min(...wide.map((x) => Math.abs(Math.log(x / size))))
    // Kümenin kıyısında kalan satırın kendi ölçüsü enine daha iyi uyuyorsa o alınır.
    if (Math.abs(Math.log(l.size / sizeOf.get(l)!)) > 0.06 && off(l.size) < off(sizeOf.get(l)!) - 0.04) sizeOf.set(l, Math.max(3, Math.round(l.size * 2) / 2))
    const near = common.filter((c) => c > l.size * 0.65 && c < l.size * 1.5).sort((a, b) => off(a) - off(b))[0]
    if (near && off(sizeOf.get(l)!) > 0.16 && off(near) < 0.08) sizeOf.set(l, near)
  }
  // Taramanın koyuluğu (g) aynı renkteki yazılarda aynıdır; sözcüklerin düz ve kalın alanlarına en iyi oturan değer aranır.
  const facts = info.flatMap((l) => l.list.filter((w) => WORD.test(w.text)).map((w) => { const s2 = sizeOf.get(l)! ** 2; return { w, size: sizeOf.get(l)!, thin: Math.log(w.area / (plain.area(w.text) * s2)), gain: Math.max(0.1, Math.log(bold.area(w.text) / plain.area(w.text))) } }))
  type Fact = typeof facts[number]
  const darkness = (list: Fact[]): number => {
    let [g, least] = [0, Infinity]
    for (let t = -0.5; t <= 0.6; t += 0.02) {
      const miss = list.reduce((n, f) => n + Math.min(0.25, Math.abs(f.thin - t), Math.abs(f.thin - t - f.gain)) * f.w.text.length, 0) / list.reduce((n, f) => n + f.w.text.length, 0.01) + Math.abs(t - 0.05) * 0.06
      if (miss < least) [g, least] = [t, miss]
    }
    return g
  }
  // Soluk yazı, koyu zemindeki açık yazı ve küçük yazı başka koyulukta görünür; kendi içinde değerlendirilir.
  const shade = (f: Fact): number => { const v = f.w.color[0] * 0.3 + f.w.color[1] * 0.59 + f.w.color[2] * 0.11; return (v < 80 ? 0 : v < 125 ? 1 : v < 180 ? 2 : 3) + (f.size < body * 0.92 ? 4 : 0) }
  const all = darkness(facts)
  const own = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => { const list = facts.filter((f) => shade(f) === k); return list.length < 8 ? all : darkness(list) })
  const lean = new Map(facts.map((f) => [f.w, (f.thin - own[shade(f)]) / f.gain]))
  const words: LiftWord[] = []
  for (const l of info) {
    const size = sizeOf.get(l)!
    // Kısa sözcüğün ölçümü oynaktır; yanındakilerle birlikte karar verilir.
    const v = l.list.map((w) => ({ v: lean.get(w), n: Math.min(8, w.text.length) }))
    const mean = (a: number, b: number): number => { let [s, n] = [0, 0]; for (let i = Math.max(0, a); i <= Math.min(v.length - 1, b); i++) if (v[i].v !== undefined) { s += v[i].v! * v[i].n; n += v[i].n } return n ? s / n : 0 }
    const whole = mean(0, v.length - 1)
    const heavy = l.list.map((_, i) => { const own = v[i].v ?? whole; const around = mean(i - 1, i + 1); return v[i].n < 4 ? (own + around) / 2 > 0.6 : own * 0.85 + around * 0.15 > 0.55 })
    if (whole > 0.72) heavy.fill(true)
    const face = (i: number): Metric => heavy[i] ? bold : plain
    const stretch = Math.round(Math.min(1.45, Math.max(0.62, l.list.reduce((n, w) => n + w.ink.w, 0) / l.list.reduce((n, w, i) => n + face(i).ink(w.text) * size, 0))) * 50) / 50
    const long = l.list.filter((w) => w.text.length > 3)
    const italic = long.reduce((n, w) => n + w.text.length, 0) > 7 && median(long.map((w) => w.slant)) > 1.08
    const tint = [0, 1, 2].map((i) => median(l.list.map((w) => w.color[i]))) as Color
    l.list.forEach((w, i) => {
      const c = Math.max(...w.color.map((x, j) => Math.abs(x - tint[j]))) > 60 ? w.color : tint
      // Taramanın solgun siyahı siyah sayılır.
      const color = Math.max(...c) - Math.min(...c) < 34 && Math.max(...c) < 120 ? [0, 0, 0] as Color : c
      const x = w.ink.x - face(i).left(w.text) * size * stretch
      // Ortak genişlikte çizilince sonraki sözcüğe yapışan sözcük kendi yerine sığdırılır; yoksa aradaki boşluk kaybolur.
      const next = l.list[i + 1]
      const [room, long] = [next ? next.ink.x - w.ink.x - w.ink.w : 0, face(i).width(w.text) * size]
      const limit = next && room > 0.15 * size ? next.ink.x - Math.min(room, 0.24 * size) - x : Infinity
      const own = long * stretch > limit ? Math.max(0.62, stretch * 0.85, Math.floor((limit / long) * 100) / 100) : stretch
      words.push({ text: w.text, x, base: l.own, ink: w.cover, size, stretch: own, bold: heavy[i], italic, color, family })
      for (const u of w.ups ?? []) {
        const small = Math.min(size, Math.max(2, Math.round((u.ink.h / face(i).top(u.text)) * 0.97 * 2) / 2))
        const fit = Math.round(Math.min(1.4, Math.max(0.65, u.ink.w / (face(i).ink(u.text) * small))) * 50) / 50
        words.push({ text: u.text, x: u.ink.x - face(i).left(u.text) * small * fit, base: u.ink.y + u.ink.h, ink: u.ink, size: small, stretch: fit, bold: heavy[i], italic, color, family })
      }
    })
  }
  return { words, left }
}
