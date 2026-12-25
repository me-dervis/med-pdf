/** Ekranda baskı benzetimi. RGB'den yaklaşık hesaplanır; matbaanın renk profili kullanılmaz. */
export interface Proof { gray: boolean; plates: [boolean, boolean, boolean, boolean] }
export function applyProof(d: Uint8Array | Uint8ClampedArray, p: Proof): void {
  const [c, m, y, k] = p.plates
  for (let i = 0; i < d.length; i += 4) {
    const [r, g, b] = [d[i], d[i + 1], d[i + 2]]
    if (p.gray) { d[i] = d[i + 1] = d[i + 2] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b); continue }
    // K = 1 - en parlak kanal; C, M, Y kalan bölümün paylarıdır. Kalıplar yeniden üst üste basılır.
    const top = Math.max(r, g, b)
    const black = k ? top / 255 : 1
    const share = (v: number, on: boolean): number => on && top ? v / top : 1
    d[i] = Math.round(255 * share(r, c) * black); d[i + 1] = Math.round(255 * share(g, m) * black); d[i + 2] = Math.round(255 * share(b, y) * black)
  }
}
