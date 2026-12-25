/**
 * Formdaki hesaplama betiklerinin yalnızca bilinen kalıplarını okur: AFSimple_Calculate, dört işlem ve alan değerleri.
 * Betik hiçbir zaman çalıştırılmaz; kalıba uymayan hesap yapılmaz ve kullanıcıya söylenir.
 */
type Get = (name: string) => string
export interface Calc { names: string[]; run(get: Get): number }
/** Yazılan değeri sayıya çevirir: 1.234,56 ile 1,234.56 aynı sayılır. */
export function toNumber(s: string): number {
  let t = s.replace(/[^\d.,()\-]/g, '')
  const negative = /^\(.*\)$/.test(t) || t.startsWith('-')
  t = t.replace(/[()\-]/g, '')
  const [dot, comma] = [t.lastIndexOf('.'), t.lastIndexOf(',')]
  if (dot >= 0 && comma >= 0) t = dot > comma ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(',', '.')
  else if (comma >= 0) t = t.split(',').length > 2 ? t.replace(/,/g, '') : t.replace(',', '.')
  else if (t.split('.').length > 2) t = t.replace(/\./g, '')
  const n = Number(t || 0)
  return Number.isFinite(n) ? (negative ? -n : n) : 0
}
const tidy = (n: number): number => Number.isFinite(n) ? Math.round(n * 1e8) / 1e8 : 0

export function parseCalc(script: string): Calc | null {
  const js = script.replace(/\/\*\*?\s*BVCALC[\s\S]*?EVCALC\s*\*\*?\//g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').trim()
  const simple = /^AFSimple_Calculate\(\s*"(SUM|PRD|AVG|MIN|MAX)"\s*,\s*(?:new Array\s*\(([\s\S]*)\)|\[([\s\S]*)\]|"([^"]*)")\s*\)\s*;?$/.exec(js)
  if (simple) {
    const names = simple[4] !== undefined ? simple[4].split(',').map((x) => x.trim()).filter(Boolean) : [...(simple[2] ?? simple[3]).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((x) => (x[1] ?? x[2]).replace(/\\(.)/g, '$1'))
    if (!names.length) return null
    const how = simple[1]
    return { names, run: (get) => {
      const all = names.map(get)
      const v = all.map(toNumber)
      if (how === 'SUM') return tidy(v.reduce((a, b) => a + b, 0))
      if (how === 'PRD') return tidy(v.reduce((a, b) => a * b, 1))
      if (how === 'AVG') return tidy(v.reduce((a, b) => a + b, 0) / v.length)
      return how === 'MIN' ? Math.min(...v) : Math.max(...v)
    } }
  }
  try { return expression(js) } catch { return null }
}

type Node = (get: Get) => number
function expression(js: string): Calc | null {
  const tokens: string[] = []
  const lex = /\s*(?:("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_$][\w$]*)|([-+*/().,;=]))/y
  let at = 0
  while (js.slice(at).trim()) { lex.lastIndex = at; const m = lex.exec(js); if (!m) return null; tokens.push(m[1] ?? m[2] ?? m[3] ?? m[4]); at = lex.lastIndex }
  if (!tokens.length || tokens.length > 2000) return null
  let i = 0
  const names = new Set<string>()
  const vars = new Map<string, Node>()
  const is = (t: string): boolean => tokens[i] === t && (i++, true)
  const need = (...all: string[]): void => { for (const t of all) if (!is(t)) throw new Error() }
  const sum = (): Node => { let a = product(); for (;;) { if (is('+')) { const [x, y] = [a, product()]; a = (g) => x(g) + y(g) } else if (is('-')) { const [x, y] = [a, product()]; a = (g) => x(g) - y(g) } else return a } }
  const product = (): Node => { let a = unary(); for (;;) { if (is('*')) { const [x, y] = [a, unary()]; a = (g) => x(g) * y(g) } else if (is('/')) { const [x, y] = [a, unary()]; a = (g) => { const d = y(g); return d ? x(g) / d : 0 } } else return a } }
  let deep = 0
  const unary = (): Node => {
    if (++deep > 200) throw new Error()
    try {
      if (is('-')) { const a = unary(); return (g) => -a(g) }
      if (is('+')) return unary()
      if (is('(')) { const a = sum(); need(')'); return a }
      const t = tokens[i++]
      if (t === undefined) throw new Error()
      if (/^[\d.]/.test(t) && t !== '.') { const n = Number(t); return () => n }
      if (t === 'this') { need('.', 'getField'); return field() }
      if (t === 'getField') return field()
      if (['Number', 'parseFloat', 'AFMakeNumber'].includes(t)) { need('('); const a = sum(); need(')'); return a }
      if (t === 'Math') { need('.'); const f = tokens[i++]; if (!['round', 'floor', 'ceil', 'abs'].includes(f)) throw new Error(); need('('); const a = sum(); need(')'); return (g) => Math[f as 'round'](a(g)) }
      const v = vars.get(t)
      if (!v) throw new Error()
      return v
    } finally { deep-- }
  }
  const field = (): Node => {
    need('(')
    const s = tokens[i++]
    if (!/^["']/.test(s ?? '')) throw new Error()
    need(')', '.')
    if (!is('value') && !is('valueAsString')) throw new Error()
    const name = s.slice(1, -1).replace(/\\(.)/g, '$1')
    names.add(name)
    return (g) => toNumber(g(name))
  }
  let result: Node | null = null
  while (i < tokens.length) {
    if (is(';')) continue
    if (is('event')) { need('.', 'value', '='); result = sum() }
    else { if (!is('var')) { is('let') || is('const') }; const name = tokens[i++]; need('='); vars.set(name, sum()) }
    if (i < tokens.length && !is(';') && !['var', 'let', 'const', 'event'].includes(tokens[i])) throw new Error()
  }
  const r = result
  return r && { names: [...names], run: (g) => tidy(r(g)) }
}

/** AFNumber_Format ve AFPercent_Format betiğine göre görünecek yazı. Kalıp bilinmiyorsa değerin kendisi. */
export function formatNumber(value: number, script: string): string {
  const pct = /^\s*AFPercent_Format\(\s*(\d+)\s*,\s*(\d)/.exec(script)
  if (pct) return `${group(value * 100, Number(pct[1]), Number(pct[2]))}%`
  const f = /^\s*AFNumber_Format\(\s*(\d+)\s*,\s*(\d)\s*,\s*\d\s*,\s*\d\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*(true|false)/.exec(script)
  if (!f) return String(value)
  const unit = f[3].replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1')
  const n = group(Math.abs(value), Number(f[1]), Number(f[2]))
  return `${value < 0 ? '-' : ''}${f[4] === 'true' ? unit + n : n + unit}`
}
function group(v: number, digits: number, style: number): string {
  const [whole, part] = Math.abs(v).toFixed(Math.min(10, digits)).split('.')
  const [thousand, point] = ([[',', '.'], ['', '.'], ['.', ','], ['', ','], ["'", '.']] as const)[style] ?? ['', '.']
  return `${v < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+$)/g, thousand)}${part ? point + part : ''}`
}
