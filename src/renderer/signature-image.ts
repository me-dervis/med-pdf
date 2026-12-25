export interface Graphic { kind: 'name' | 'draw' | 'image'; name: string; canvas: HTMLCanvasElement | null; image: HTMLImageElement | null }
const INK = '#142c4c'
const FONT = "'Commissioner Variable', sans-serif"

const contain = (c: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, x: number, y: number, w: number, h: number): void => {
  const s = Math.min(w / sw, h / sh)
  c.drawImage(src, x + (w - sw * s) / 2, y + (h - sh * s) / 2, sw * s, sh * s)
}
function fitText(c: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, size: number, weight: number): void {
  c.font = `${weight} ${size}px ${FONT}`
  const real = c.measureText(text).width
  c.font = `${weight} ${real > w ? (size * w) / real : size}px ${FONT}`
  c.fillText(text, x, y)
}

/** Çizimin boş kenarlarını atar; imza, ayrılan alanı doldurur. */
function trimmed(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const { width: w, height: h } = src
  const d = src.getContext('2d')!.getImageData(0, 0, w, h).data
  let [x1, y1, x2, y2] = [w, h, -1, -1]
  for (let i = 3; i < d.length; i += 4) if (d[i]) { const p = (i - 3) / 4; const x = p % w; const y = (p - x) / w; x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y) }
  if (x2 < 0) return null
  const out = document.createElement('canvas')
  out.width = x2 - x1 + 1; out.height = y2 - y1 + 1
  out.getContext('2d')!.drawImage(src, -x1, -y1)
  return out
}

/** Belgeye konacak görüntünün kendisi; onay ekranında da aynısı gösterilir. */
export async function signatureImage(g: Graphic, details: string[] | null, w: number, h: number): Promise<Uint8Array> {
  await document.fonts.ready
  const S = Math.min(4, 2400 / w)
  const el = document.createElement('canvas')
  el.width = Math.round(w * S); el.height = Math.round(h * S)
  const c = el.getContext('2d')!
  c.scale(S, S)
  c.fillStyle = INK
  c.textBaseline = 'middle'
  const gw = details ? w * 0.42 : w
  const m = Math.min(w, h) * 0.06
  const drawn = g.kind === 'draw' && g.canvas ? trimmed(g.canvas) : null
  if (drawn) contain(c, drawn, drawn.width, drawn.height, m, m, gw - 2 * m, h - 2 * m)
  else if (g.kind === 'image' && g.image) contain(c, g.image, g.image.naturalWidth, g.image.naturalHeight, m, m, gw - 2 * m, h - 2 * m)
  else {
    const words = g.name.trim().split(/\s+/)
    const lines = details && words.length > 1 ? [words.slice(0, -1).join(' '), words.at(-1)!] : [g.name.trim()]
    const size = Math.min((h - 2 * m) / lines.length, 30) * 0.8
    lines.forEach((t, i) => fitText(c, t, m, h / 2 + (i - (lines.length - 1) / 2) * size * 1.15, gw - 2 * m, size, 600))
  }
  if (details) {
    const x = gw + m
    const step = (h - 2 * m) / details.length
    details.forEach((t, i) => fitText(c, t, x, m + step * (i + 0.5), w - x - m, Math.min(step * 0.72, 12), i === 1 ? 650 : 400))
  }
  const blob = await new Promise<Blob | null>((r) => el.toBlob(r, 'image/png'))
  return new Uint8Array(await blob!.arrayBuffer())
}
