/** Taranmış sayfayı düzenlenebilir yapmak için: sözcükler tanınır; yazı tipi, boyutu, kalınlığı ve rengi görüntüden kestirilir. */
import type { Color, LiftWord, Rect } from '../shared/types'
import { face, families } from '../engine/families'
import { subset } from '../engine/subset'
import type { PdfDocument } from '../engine/pdf-document'
import type { Env } from './jobs'
import { using } from './jobs'
import { png } from './layout'
import { start, type Json } from './ocr'

export interface LiftPage { page: number; dpi: number; angle: number; words: LiftWord[]; confidence: number; skipped: number }
export const scannedPages = (env: Env, bytes: Uint8Array, password: string, pages: number[]): Promise<number[]> => using(env.m, bytes, password, (d) => pages.filter((p) => d.editPage(p).scanned))

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1] ?? 0 }
interface Glyph { w: number; a: number; l: number; r: number; t: number }
interface Metric { width(t: string): number; /** Harflerin mürekkep alanı (em kare). */ area(t: string): number; /** Taban çizgisinin üstündeki boy. */ top(t: string): number; /** İlk harfin solundaki boşluk. */ left(t: string): number; /** Mürekkebin kapladığı en. */ ink(t: string): number }
/** Harflerin genişliği ve çizim alanı, yazı tipinin kendisinden okunur. */
function metric(d: PdfDocument, family: string, bold: boolean, cache: Map<string, Metric>): Metric {
  const key = `${family} ${bold}`
  const known = cache.get(key)
  if (known) return known
  const { m } = d
  const f = face(family, bold, false)
  const data = subset(f.bytes, Array.from({ length: 0x250 }, (_, i) => i).filter((c) => c > 32 && f.has(c)))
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
const HANGS = /[gjpqyçşÇŞğ,;()/@Q|\[\]{}_$]/
interface Raw { text: string; conf: number; ink: Rect; base: number; line: number; area: number; slant: number; color: Color }
interface Pic { data: Uint8Array; w: number; h: number }
const light = (p: Pic, o: number): number => p.data[o] * 0.3 + p.data[o + 1] * 0.59 + p.data[o + 2] * 0.11

/** Tablo çizgileri ve alt çizgiler, harflere değip okumayı bozmasın diye yalnızca okunan kopyadan silinir. */
function unline(p: Pic): void {
  const { w, h, data } = p
  const dark = new Uint8Array(w * h)
  for (let i = 0; i < dark.length; i++) dark[i] = light(p, i * 4) < 150 ? 1 : 0
  const wipe = new Uint8Array(w * h)
  const scan = (n: number, m: number, at: (i: number, j: number) => number, least: number): void => {
    for (let j = 0; j < m; j++) for (let i = 0, from = 0; i <= n; i++) {
      if (i < n && dark[at(i, j)]) continue
      if (i - from > least) {
        // Kalın bant çizgi değildir; içinde açık renkli yazı olabilir.
        const thick = [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => { const q = from + Math.floor((i - from) * f); let [a, b] = [j, j]; while (a > 0 && j - a < 14 && dark[at(q, a - 1)]) a--; while (b < m - 1 && b - j < 14 && dark[at(q, b + 1)]) b++; return b - a + 1 })
        if (median(thick) <= 9) for (let q = from; q < i; q++) for (let b = Math.max(0, j - 1); b <= Math.min(m - 1, j + 1); b++) wipe[at(q, b)] = 1
      }
      from = i + 1
    }
  }
  scan(w, h, (i, j) => j * w + i, 170)
  scan(h, w, (i, j) => i * w + j, 95)
  for (let i = 0; i < wipe.length; i++) if (wipe[i]) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 250
}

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
  if (hi - lo < 50) return null
  const ground = bins.indexOf(Math.max(...bins)) * 8 + 4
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

export async function readScan(env: Env, bytes: Uint8Array, password: string, pages: number[], langs: string): Promise<LiftPage[]> {
  const { api, core } = await start(langs)
  return using(env.m, bytes, password, async (d) => {
    const out: (LiftPage & { raw: Raw[] })[] = []
    const cache = new Map<string, Metric>()
    for (const [n, page] of pages.entries()) {
      env.progress(`${page + 1}. sayfa çevriliyor`, (100 * n) / pages.length)
      const size = d.info().pages[page]
      const dpi = Math.min(300, (5000 / Math.max(size.width, size.height)) * 72)
      const show = (): Pic => {
        const b = d.render(page, dpi / 72, true, false, true)
        const pic = { data: b.data, w: b.width, h: b.height }
        unline(pic)
        core.FS.writeFile('/input', png(b.width, b.height, b.data))
        if (api.SetImageFile(1, 0) === 1) throw new Error('Sayfa görüntüsü okunamadı.')
        return pic
      }
      let pic = show()
      api.FindLines()
      let angle = (Math.atan(api.GetGradient()) * 180) / Math.PI
      if (!Number.isFinite(angle) || Math.abs(angle) < 0.25 || Math.abs(angle) > 15) angle = 0
      if (angle) { await d.edit({ type: 'straighten', page, angle }); pic = show() }
      api.Recognize(null)
      const k = 72 / dpi
      const raw: Raw[] = []
      let [line, skipped] = [0, 0]
      for (const b of (JSON.parse(api.GetJSONText()) as Json).blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
        line++
        const { x0, y0, x1, y1 } = l.baseline
        const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0
        const mean = l.words.reduce((s, w) => s + w.confidence, 0) / l.words.length
        const from = raw.length
        for (const w of l.words) {
          let text = w.text.trim()
          if (!text) continue
          const seen = look(pic, w.bbox)
          // Telefon numarasının başındaki artı, küçük yazıda yıldız sanılır.
          if (/^\*\d{10,13}$/.test(text)) text = `+${text.slice(1)}`
          // Yuvarlak madde işareti çoğunlukla “e” ya da “o” diye okunur; içi dolu olduğundan ayırt edilir.
          if (seen && w === l.words[0] && l.words.length > 1 && /^[eo©®«»¢*·°.]$/.test(text)) {
            const [bw, bh] = [seen.box.x1 - seen.box.x0 + 1, seen.box.y1 - seen.box.y0 + 1]
            if (Math.abs(bw - bh) < 0.25 * bh && seen.area > 0.62 * bw * bh && bh > 5 && y0 - seen.box.y1 > bh * 0.15) { text = '•'; w.confidence = 95 }
          }
          // Okunduğu kesin olmayan parça, çizgi ya da leke görüntü olarak kalır.
          if (!seen || w.confidence < 45 || mean < 50 || (!/[\p{L}\p{N}]/u.test(text) && (w.confidence < 80 || !/^[-–—•.,:;/&()%+=*"'“”‘’]+$/.test(text)))) { skipped++; continue }
          const base = y0 + slope * ((w.bbox.x0 + w.bbox.x1) / 2 - x0)
          raw.push({ text, conf: w.confidence, line, base: base * k, area: seen.area * k * k, slant: seen.slant, color: seen.color, ink: { x: seen.box.x0 * k, y: seen.box.y0 * k, w: (seen.box.x1 - seen.box.x0 + 1) * k, h: (seen.box.y1 - seen.box.y0 + 1) * k } })
        }
        // Aynı yer iki kez okunduysa daha emin olunan kalır.
        for (let i = raw.length - 1; i >= from; i--) {
          const a = raw[i].ink
          const twin = raw.findIndex((r, j) => j < from && Math.min(a.x + a.w, r.ink.x + r.ink.w) - Math.max(a.x, r.ink.x) > 0.4 * Math.min(a.w, r.ink.w) && Math.min(a.y + a.h, r.ink.y + r.ink.h) - Math.max(a.y, r.ink.y) > 0.4 * Math.min(a.h, r.ink.h))
          if (twin >= 0) { if (raw[twin].conf < raw[i].conf) { const id = raw[twin].line; raw[twin] = { ...raw[i], line: id } } raw.splice(i, 1) }
        }
        // Çoğu okunamayan satır el yazısı ya da imzadır; içinden tek sözcük çekilip alınmaz.
        const size = (v: { text: string }[]): number => v.reduce((s, w) => s + w.text.trim().length, 0)
        const own = raw.slice(from)
        // Renkli kalemle yazılmış, tam okunamayan satır da el yazısıdır.
        const inked = own.length > 0 && median(own.map((w) => Math.max(...w.color) - Math.min(...w.color))) > 45 && (own.length < l.words.length || own.some((w) => w.conf < 80))
        if (own.length && (inked || size(own) < size(l.words) * 0.5)) { skipped += raw.length - from; raw.length = from }
      }
      out.push({ page, dpi: Math.min(200, dpi), angle, words: [], raw, skipped, confidence: raw.length ? raw.reduce((a, b) => a + b.conf, 0) / raw.length : 0 })
    }
    // Belge çoğunlukla tek yazı tipiyle yazılır: sayfanın kendi sonucu belirgin üstün değilse belgeninki alınır.
    const of = (f: string, b: boolean): Metric => metric(d, f, b, cache)
    const have = families()
    const tries = ['Arial', 'Times New Roman', 'Calibri', 'Verdana'].filter((f) => have.includes(f))
    if (!tries.length) tries.push(have[0])
    const pick = (raw: Raw[]): [string, number][] => tries.map((f): [string, number] => [f, misfit(raw, of(f, false), of(f, true))]).sort((a, b) => a[1] - b[1])
    const common = pick(out.flatMap((p) => p.raw.map((w) => ({ ...w, line: w.line + p.page * 10_000 }))))[0][0]
    return out.map(({ raw, ...p }) => {
      const own = pick(raw)
      const family = own[0][1] < own.find((x) => x[0] === common)![1] * 0.8 ? own[0][0] : common
      const { words, left } = fitWords(raw, of(family, false), of(family, true), family)
      return { ...p, words, skipped: p.skipped + left }
    })
  })
}

const WORD = /[\p{L}\p{N}]/u
interface Part { list: Raw[]; own: number; size: number }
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
      out.push({ list, own, size })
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

function fitWords(raw: Raw[], plain: Metric, bold: Metric, family: string): { words: LiftWord[]; left: number } {
  // İki satır birbirine karışmışsa sözcük boyundan belli olur; görüntü olarak kalır.
  const mixed = new Set(parts(raw, plain).flatMap((p) => p.list.filter((w) => w.ink.h > p.size * 1.45)))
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
  const sizeOf = new Map(groups.flatMap((g) => g.items.map((l) => [l, Math.max(3, Math.round(median(g.sizes) * 2) / 2)] as const)))
  // Leke yüzünden boyu yanlış ölçülen satır: eni, sayfadaki başka bir boyutla daha iyi tutuyorsa o boyuttadır.
  const common = groups.filter((g) => g.sizes.length > 4).map((g) => Math.round(median(g.sizes) * 2) / 2)
  for (const l of info) {
    const wide = [plain, bold].map((m) => l.list.reduce((n, w) => n + w.ink.w, 0) / l.list.reduce((n, w) => n + m.ink(w.text), 0))
    const off = (size: number): number => Math.min(...wide.map((x) => Math.abs(Math.log(x / size))))
    // Kümenin kıyısında kalan satırın kendi ölçüsü enine daha iyi uyuyorsa o alınır.
    if (Math.abs(Math.log(l.size / sizeOf.get(l)!)) > 0.06 && off(l.size) < off(sizeOf.get(l)!) - 0.04) sizeOf.set(l, Math.max(3, Math.round(l.size * 2) / 2))
    const near = common.filter((c) => c > l.size * 0.65 && c < l.size * 1.5).sort((a, b) => off(a) - off(b))[0]
    if (near && off(sizeOf.get(l)!) > 0.16 && off(near) < 0.08) sizeOf.set(l, near)
  }
  // Taramanın koyuluğu (g) bütün sayfada aynıdır; sözcüklerin düz ve kalın alanlarına en iyi oturan değer aranır.
  const facts = info.flatMap((l) => l.list.filter((w) => WORD.test(w.text)).map((w) => { const s2 = sizeOf.get(l)! ** 2; return { w, thin: Math.log(w.area / (plain.area(w.text) * s2)), gain: Math.max(0.1, Math.log(bold.area(w.text) / plain.area(w.text))) } }))
  let [g, least] = [0, Infinity]
  for (let t = -0.5; t <= 0.6; t += 0.02) {
    const miss = facts.reduce((n, f) => n + Math.min(0.25, Math.abs(f.thin - t), Math.abs(f.thin - t - f.gain)) * f.w.text.length, 0) / facts.reduce((n, f) => n + f.w.text.length, 0.01) + Math.abs(t - 0.05) * 0.06
    if (miss < least) [g, least] = [t, miss]
  }
  const lean = new Map(facts.map((f) => [f.w, (f.thin - g) / f.gain]))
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
      words.push({ text: w.text, x: w.ink.x - face(i).left(w.text) * size * stretch, base: l.own, ink: w.ink, size, stretch, bold: heavy[i], italic, color, family })
    })
  }
  return { words, left }
}
