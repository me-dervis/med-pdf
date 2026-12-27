/** Yerinde yazmanın metin modeli: kutunun satırları paragraflara birleşir, yazılanlar sonra yeniden satırlara dağıtılır. */
import type { Align, EditBlock, EditRun, OutLine, RunStyle } from './types'

export interface Char { c: string; s: number }
/** `from`: paragrafın ilk satırı; yeni açılan paragrafta null. */
export interface Para { chars: Char[]; from: number | null }
export interface Model { paras: Para[]; styles: RunStyle[] }

const key = (s: RunStyle): string => JSON.stringify([s.source, s.family, s.size, s.color, s.bold, s.italic, s.stretch, s.track, s.rise ?? 0])
export function styleIndex(m: { styles: RunStyle[] }, s: RunStyle): number {
  const k = key(s)
  const i = m.styles.findIndex((x) => key(x) === k)
  return i >= 0 ? i : m.styles.push(s) - 1
}
interface Span { line: number; start: number; end: number; joined: boolean }
/** Paragrafın satırları ve harf aralıkları. Sözcüğü satır sonunda bölen tire ekranda birleşir. */
function join(b: EditBlock, first: number, m: { styles: RunStyle[] }): { chars: Char[]; spans: Span[]; next: number } {
  const chars: Char[] = []
  const spans: Span[] = []
  let i = first
  for (; i < b.lines.length; i++) {
    const l = b.lines[i]
    const own = l.runs.flatMap((r) => { const s = styleIndex(m, r.style); return [...r.text].map((c) => ({ c, s })) })
    const start = chars.length
    chars.push(...own)
    const more = l.soft && i + 1 < b.lines.length
    const cut = more && /\p{Ll}-$/u.test(own.slice(-2).map((x) => x.c).join('')) && /^\p{Ll}/u.test(b.lines[i + 1].runs[0]?.text ?? '')
    if (cut) chars.pop()
    spans.push({ line: i, start, end: chars.length, joined: cut })
    if (!more) break
    if (!cut) chars.push({ c: ' ', s: chars.at(-1)?.s ?? 0 })
  }
  return { chars, spans, next: i + 1 }
}
export function modelOf(b: EditBlock): Model {
  const styles: RunStyle[] = []
  const paras: Para[] = []
  for (let i = 0; i < b.lines.length;) { const p = join(b, i, { styles }); paras.push({ chars: p.chars, from: i }); i = p.next }
  return { paras, styles }
}
export function runs(chars: Char[], styles: RunStyle[]): EditRun[] {
  const out: (EditRun & { s: number })[] = []
  for (const { c, s } of chars) { const l = out.at(-1); if (l?.s === s) l.text += c; else out.push({ text: c, s, style: styles[s] }) }
  return out.map(({ text, style }) => ({ text, style }))
}
const same = (a: Char | undefined, b: Char | undefined): boolean => !!a && !!b && a.c === b.c && a.s === b.s
/** Yalnızca gerçekten değişen satırlar yeniden yazılır; ötekiler belgede olduğu gibi kalır. */
export function outLines(b: EditBlock, m: Model): OutLine[] {
  const out: OutLine[] = []
  for (const p of m.paras) {
    if (p.from === null) { out.push({ from: null, same: false, runs: runs(p.chars, m.styles), soft: false }); continue }
    const old = join(b, p.from, m)
    const keep = (s: Span): OutLine => ({ from: s.line, same: true, runs: b.lines[s.line].runs, soft: s.line + 1 < old.next })
    const [a, z] = [old.chars, p.chars]
    let head = 0
    while (head < a.length && same(a[head], z[head])) head++
    if (head === a.length && head === z.length) { out.push(...old.spans.map(keep)); continue }
    let tail = 0
    while (tail < Math.min(a.length, z.length) - head && same(a[a.length - 1 - tail], z[z.length - 1 - tail])) tail++
    // Değişikliğin değdiği sözcüğün satırı da yeniden yazılır.
    const before = old.spans.filter((s) => s.end < head)
    const after = old.spans.filter((s) => s.start > a.length - tail)
    const mid = old.spans.slice(before.length, old.spans.length - after.length)
    const from = mid[0]?.start ?? 0
    const to = z.length - (after.length ? a.length - after[0].start : 0)
    const text = z.slice(from, to)
    while (after.length && text.at(-1)?.c === ' ') text.pop()
    out.push(...before.map(keep), { from: mid[0]?.line ?? p.from, same: false, runs: runs(text, m.styles), soft: after.length > 0 }, ...after.map(keep))
  }
  return out
}
/** Genişlik değişince her paragraf baştan dağıtılır. */
export const wholeLines = (m: Model): OutLine[] => m.paras.map((p) => ({ from: p.from, same: false, runs: runs(p.chars, m.styles), soft: false }))
export const plainText = (m: Model): string => m.paras.map((p) => p.chars.map((x) => x.c).join('')).join('\n')

export interface Look { family: string; size: number; color: string; bold: boolean; italic: boolean; align: Align; spread: number }
