/** Taranmış sayfayı okumaya hazırlar: her nokta kendi zeminiyle kıyaslanır; koyu zemindeki açık yazı ve soluk yazı da beyaz üstüne siyah olur. */
export interface Pic { data: Uint8Array; w: number; h: number }
export interface Box { x0: number; y0: number; x1: number; y1: number }
/** `gray`: beyaz üstüne siyah sayfa. `back`: hücre hücre zemin rengi. */
export interface Paper { gray: Uint8Array; w: number; h: number; back: Float32Array; across: number }

/** Sayfadaki düz çizgi: `at` yeri, `a` ile `b` iki ucu, `thick` kalınlığı (nokta). */
export interface Streak { down: boolean; at: number; a: number; b: number; thick: number; color: [number, number, number] }

/** Zemin, bu kadar noktalık karelerle aranır. */
const CELL = 4
/** Bu değerden koyu nokta mürekkeptir. */
export const INK = 150
const FAINT = 170

export function paper({ data, w, h }: Pic): Paper {
  const [cw, ch] = [Math.ceil(w / CELL), Math.ceil(h / CELL)]
  const n = cw * ch
  const low = new Uint8Array(n * 3)
  for (let cy = 0, c = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++, c++) {
    let [r, g, b, k] = [0, 0, 0, 0]
    const [x1, y1] = [Math.min(w, (cx + 1) * CELL), Math.min(h, (cy + 1) * CELL)]
    for (let y = cy * CELL; y < y1; y++) for (let x = cx * CELL, o = (y * w + x) * 4; x < x1; x++, o += 4) { r += data[o]; g += data[o + 1]; b += data[o + 2]; k++ }
    low[c * 3] = r / k; low[c * 3 + 1] = g / k; low[c * 3 + 2] = b / k
  }
  // Komşusundan az ayrılan kareler aynı zemindir; gölge ve renk geçişi böylece zemin sayılır.
  const part = new Int32Array(n)
  const ground = new Uint8Array(n)
  const list = new Int32Array(n)
  for (let s = 0, id = 1; s < n; s++) {
    if (part[s]) continue
    let size = 1
    let [l, r, t, b] = [cw, 0, ch, 0]
    list[0] = s; part[s] = id
    for (let q = 0; q < size; q++) {
      const c = list[q]
      const [x, y, o] = [c % cw, Math.floor(c / cw), c * 3]
      if (x < l) l = x
      if (x > r) r = x
      if (y < t) t = y
      if (y > b) b = y
      for (let k = 0; k < 4; k++) {
        const i = k === 0 ? (x > 0 ? c - 1 : -1) : k === 1 ? (x < cw - 1 ? c + 1 : -1) : k === 2 ? c - cw : c + cw
        if (i < 0 || i >= n || part[i] || Math.abs(low[o] - low[i * 3]) > 8 || Math.abs(low[o + 1] - low[i * 3 + 1]) > 8 || Math.abs(low[o + 2] - low[i * 3 + 2]) > 8) continue
        part[i] = id; list[size++] = i
      }
    }
    // Küçük parça ancak dört kenarı dolu bir kutuysa zemindir; değilse iri bir harfin gövdesi olabilir.
    let ok = size > 6000
    if (!ok && size > 120 && r - l > 12 && b - t > 6) {
      const full = (len: number, at: (i: number, k: number) => number): boolean => { let f = 0; for (let i = 0; i < len; i++) if (part[at(i, 0)] === id || part[at(i, 1)] === id) f++; return f > len * 0.8 }
      ok = full(r - l + 1, (i, k) => (t + k) * cw + l + i) && full(r - l + 1, (i, k) => (b - k) * cw + l + i) && full(b - t + 1, (i, k) => (t + i) * cw + l + k) && full(b - t + 1, (i, k) => (t + i) * cw + r - k)
    }
    if (ok) for (let q = 0; q < size; q++) ground[list[q]] = 1
    id++
  }
  // Zemin rengi yakındaki aynı parçadan okunur; harflerin altına en yakın zeminden yayılır.
  const back = new Float32Array(n * 3)
  let [head, tail] = [0, 0]
  for (let c = 0; c < n; c++) if (ground[c]) {
    const [x, y] = [c % cw, Math.floor(c / cw)]
    let [r, g, b, k] = [0, 0, 0, 0]
    for (let j = Math.max(0, y - 6); j <= Math.min(ch - 1, y + 6); j += 2) for (let i = Math.max(0, x - 6); i <= Math.min(cw - 1, x + 6); i += 2) { const q = j * cw + i; if (part[q] === part[c]) { r += low[q * 3]; g += low[q * 3 + 1]; b += low[q * 3 + 2]; k++ } }
    back[c * 3] = r / k; back[c * 3 + 1] = g / k; back[c * 3 + 2] = b / k
    list[tail++] = c
  }
  if (!tail) back.fill(255)
  while (head < tail) {
    const c = list[head++]
    const x = c % cw
    for (const i of [x > 0 ? c - 1 : -1, x < cw - 1 ? c + 1 : -1, c - cw, c + cw]) if (i >= 0 && i < n && !ground[i]) { ground[i] = 1; for (let k = 0; k < 3; k++) back[i * 3 + k] = back[c * 3 + k]; list[tail++] = i }
  }
  const gray = new Uint8Array(w * h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0, row = Math.floor(y / CELL) * cw; x < w; x++, i++) {
    const [c, o] = [(row + (x >> 2)) * 3, i * 4]
    const v = 255 - (Math.max(Math.abs(data[o] - back[c]), Math.abs(data[o + 1] - back[c + 1]), Math.abs(data[o + 2] - back[c + 2])) - 14) * 1.9
    gray[i] = v < 0 ? 0 : v > 255 ? 255 : v
  }
  return { gray, w, h, back, across: cw }
}

/** Tablo çizgileri ve alt çizgiler, harflere değip okumayı bozmasın diye okunan kopyalardan silinir. Kalın bant çizgi değildir. Silinen çizgiler geri verilir. */
export function unline(p: Paper, pic: Pic, dpi: number): Streak[] {
  const { gray, w, h, back, across } = p
  const wipe = new Uint8Array(w * h)
  const thick = Math.max(3, Math.round(dpi * 0.03))
  const found: (Streak & { end: number })[] = []
  const scan = (n: number, m: number, si: number, sj: number, least: number, hole: number): void => {
    for (let j = 0; j < m; j++) for (let i = 0, from = 0, gap = 0; i <= n; i++) {
      if (i < n && gray[j * sj + i * si] < FAINT) { gap = 0; continue }
      if (i < n && i > from && ++gap <= hole) continue
      const end = i - gap
      if (end - from > least) {
        const t: number[] = []
        // Eşit aralık, eşit satırlı tabloda hep kesişme noktalarına denk gelir.
        for (let f = 1; f < 12; f++) {
          const q = (from + Math.floor((end - from) * ((f * 0.618034) % 1))) * si
          let [a, b] = [j, j]
          while (a > 0 && j - a <= thick && gray[(a - 1) * sj + q] < FAINT) a--
          while (b < m - 1 && b - j <= thick && gray[(b + 1) * sj + q] < FAINT) b++
          t.push(b - a + 1)
        }
        if (t.sort((a, b) => a - b)[5] <= thick) {
          // Kalın ya da hafif eğik çizgi art arda birkaç sırada görünür; hepsi tek çizgidir.
          const same = found.findLast((s) => s.down === (si !== 1) && j - s.end <= 2 && from <= s.b + 6 && end >= s.a - 6)
          const o = (j * sj + ((from + end) >> 1) * si) * 4
          if (same) { same.a = Math.min(same.a, from); same.b = Math.max(same.b, end); same.end = j } else found.push({ down: si !== 1, at: j, end: j, a: from, b: end, thick: t[5], color: [pic.data[o], pic.data[o + 1], pic.data[o + 2]] })
          for (let q = from; q < end; q++) for (let b = Math.max(0, j - 1); b <= Math.min(m - 1, j + 1); b++) wipe[b * sj + q * si] = 1
        }
      }
      from = i + 1; gap = 0
    }
  }
  scan(w, h, 1, w, dpi * 0.55, 2)
  // Soluk dikey çizgi yer yer kopar.
  scan(h, w, w, 1, dpi * 0.32, Math.round(dpi * 0.02))
  for (let i = 0; i < wipe.length; i++) if (wipe[i]) {
    gray[i] = 255
    const c = (Math.floor(Math.floor(i / w) / CELL) * across + ((i % w) >> 2)) * 3
    for (let k = 0; k < 3; k++) pic.data[i * 4 + k] = back[c + k]
  }
  return found.map(({ end, ...s }) => ({ ...s, at: (s.at + end) / 2 }))
}

/** Birbirine değen mürekkep noktaları: harfler ve harf parçaları. Yazı olamayacak kadar küçük ve büyükler alınmaz. */
export function blobs({ gray, w, h }: Paper, dpi: number): Box[] {
  const out: Box[] = []
  const seen = new Uint8Array(gray.length)
  const list: number[] = []
  const [least, most] = [dpi * 0.01, dpi * 0.7]
  for (let s = 0; s < gray.length; s++) {
    if (gray[s] >= INK || seen[s]) continue
    list.length = 0; list.push(s); seen[s] = 1
    const b: Box = { x0: w, y0: h, x1: 0, y1: 0 }
    for (let q = 0; q < list.length; q++) {
      const i = list[q]
      const [x, y] = [i % w, Math.floor(i / w)]
      if (x < b.x0) b.x0 = x
      if (x > b.x1) b.x1 = x
      if (y < b.y0) b.y0 = y
      if (y > b.y1) b.y1 = y
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) { const c = v * w + u; if (!seen[c] && gray[c] < INK) { seen[c] = 1; list.push(c) } }
    }
    if (list.length >= 5 && Math.max(b.x1 - b.x0, b.y1 - b.y0) >= least && b.y1 - b.y0 < most && b.x1 - b.x0 < most * 2) out.push(b)
  }
  return out
}

/** İçindekiler sayfasında başlıkla sayfa numarası arasına dizilen noktalar yanındaki yazıyı okutmaz; okunan kopyadan silinir, sayfada görüntü olarak kalır. */
export function undot(p: Paper, marks: Box[], dpi: number): Box[] {
  const small = marks.filter((b) => { const [w, h] = [b.x1 - b.x0 + 1, b.y1 - b.y0 + 1]; return Math.max(w, h) < dpi * 0.04 && w < h * 1.7 && h < w * 1.7 }).sort((a, b) => a.y1 - b.y1 || a.x0 - b.x0)
  const gone = new Set<Box>()
  for (let i = 0; i < small.length;) {
    let j = i + 1
    while (j < small.length && small[j].y1 - small[j - 1].y1 <= 1 && small[j].y1 - small[i].y1 <= dpi * 0.012) j++
    const row = small.slice(i, j).sort((a, b) => a.x0 - b.x0)
    i = j
    let run: Box[] = []
    const close = (): void => { if (run.length > 5) for (const b of run) gone.add(b); run = [] }
    for (const b of row) {
      const gap = run.length ? b.x0 - run.at(-1)!.x0 : 0
      const usual = run.length > 1 ? run[1].x0 - run[0].x0 : gap
      if (run.length && (gap > dpi * 0.11 || Math.abs(gap - usual) > Math.max(2, usual * 0.3))) close()
      run.push(b)
    }
    close()
  }
  for (const b of gone) for (let y = Math.max(0, b.y0 - 2); y <= Math.min(p.h - 1, b.y1 + 2); y++) p.gray.fill(255, y * p.w + Math.max(0, b.x0 - 2), y * p.w + Math.min(p.w, b.x1 + 3))
  return gone.size ? marks.filter((b) => !gone.has(b)) : marks
}

/** Tesseract'ın sıkıştırmasız okuduğu gri görüntü. */
export function pgm(gray: Uint8Array, w: number, h: number): Uint8Array {
  const head = Buffer.from(`P5\n${w} ${h}\n255\n`)
  const out = new Uint8Array(head.length + gray.length)
  out.set(head); out.set(gray, head.length)
  return out
}
