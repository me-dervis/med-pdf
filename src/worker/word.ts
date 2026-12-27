/** Sayfa düzenini Word belgesi olarak yazar (ECMA-376). */
import { lineHeight, said, type Cell, type Grid, type Item, type Pic, type Row, type Run, type Seg, type Sheet, type Text } from './flow'
import { emu, esc, pic, REL, rels, tw, types, XML, zip } from './writers'

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const NS = `${W} xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const isText = (x: Item | undefined): x is Text => x?.kind === 'text'

const roman = (s: string): number => { const v: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }; return [...s.toLowerCase()].reduce((n, c, i, a) => n + (v[c] < (v[a[i + 1]] ?? 0) ? -v[c] : v[c]), 0) }
const TOKEN = /(?<![\p{L}\d])(\d{1,4}|[ivxlcdm]{1,8}|[IVXLCDM]{1,8})(?![\p{L}\d])/gu
interface Number { value: number; format: 'decimal' | 'lowerRoman' | 'upperRoman'; at: number; row: number }
/** Üst ya da altbilgide, komşu sayfada bir artan ya da eksilen sayı. */
function pageNumber(sheets: Sheet[], i: number, side: 'head' | 'foot'): Number | null {
  const tokens = (s: Sheet | undefined, row: number): Number[] => s?.[side][row] ? [...line(s[side][row]).matchAll(TOKEN)].map((m) => { const d = /\d/.test(m[1]); return { value: d ? Number(m[1]) : roman(m[1]), format: d ? 'decimal' as const : m[1] === m[1].toLowerCase() ? 'lowerRoman' as const : 'upperRoman' as const, at: m.index, row } }) : []
  for (let r = 0; r < sheets[i][side].length; r++) {
    const own = tokens(sheets[i], r)
    for (const [k, t] of own.entries()) {
      const near = (j: number): boolean => { const o = tokens(sheets[j], r)[k]; return !!o && o.format === t.format && o.value - t.value === j - i }
      if (near(i + 1) || near(i - 1) || (own.length === 1 && line(sheets[i][side][r]).trim().length < 9)) return t
    }
  }
  return null
}
const line = (r: Row): string => r.segs.map((s) => said(s.runs)).join('\t')

interface Section { from: number; to: number; number: Number | null; side: 'head' | 'foot'; restart: boolean }
function sections(sheets: Sheet[]): Section[] {
  const out: Section[] = []
  const shape = (s: Sheet): string => [...s.head, ...s.foot].map((r) => line(r).replace(/\d+/g, '#').trim()).filter((t) => !/^[#ivxlcdm\s–—-]*$/i.test(t)).join('|')
  sheets.forEach((s, i) => {
    const foot = pageNumber(sheets, i, 'foot')
    const n = foot ?? pageNumber(sheets, i, 'head')
    const side = foot ? 'foot' : 'head'
    const last = out.at(-1)
    const p = sheets[i - 1]
    const lasts = i + 1 < sheets.length && shape(sheets[i + 1]) === shape(s)
    const same = last && Math.abs(p.width - s.width) < 2 && Math.abs(p.height - s.height) < 2 && !!n === !!last.number && (!n || (n.format === last.number!.format && n.value - i === last.number!.value - last.from)) && (shape(s) === shape(sheets[last.from]) || !lasts)
    if (same) last.to = i
    else out.push({ from: i, to: i, number: n, side, restart: !!n && n.value !== i + 1 })
  })
  return out
}

/** Sayfa sonunda yarım kalan paragrafı sonraki sayfadaki devamıyla birleştirir. */
function mend(sheets: Sheet[], starts: Set<number>): void {
  for (let i = sheets.length - 1; i > 0; i--) {
    const [a, b] = [sheets[i - 1].items.at(-1), sheets[i].items[0]]
    if (starts.has(i) || !isText(a) || !isText(b) || a.segs || b.segs || a.leader || b.leader || a.align === 'center' || b.align === 'center' || a.align === 'right' || b.align === 'right') continue
    const [end, go] = [a.rows.at(-1)!, b.rows[0]]
    const full = end.right + go.segs[0].lead + go.size * 0.22 >= sheets[i - 1].right - 1
    const bold = (t: Text): boolean => t.runs.every((r) => r.bold)
    if (!full || b.first > 3 || Math.abs(b.left - a.left) > 3 || Math.abs(end.size - go.size) >= 1 || bold(a) !== bold(b)) continue
    const last = a.runs.at(-1)!
    if (!/[-–/]$/.test(last.text)) last.text += ' '
    a.runs.push(...b.runs); a.rows.push(...b.rows)
    if (b.rows.length > 1 || a.rows.length - b.rows.length > 1) a.align = a.align === 'both' || b.align === 'both' ? 'both' : a.align
    if (!a.pitch) a.pitch = b.pitch
    a.after = b.after; a.joined = true
    sheets[i].items.shift()
    if (!sheets[i].items.length) sheets[i].merged = true
  }
}

/** Başlıklar: gövdeden büyük ya da bütünüyle kalın ve numaralı kısa satırlar. */
function headings(sheets: Sheet[]): void {
  const all = sheets.flatMap((s) => s.items.filter(isText))
  const weight = new Map<number, number>()
  for (const t of all) weight.set(t.rows[0].size, (weight.get(t.rows[0].size) ?? 0) + said(t.runs).length)
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 11
  const kinds: string[] = []
  for (const t of all) {
    const s = said(t.runs).trim()
    if (!s || s.length > 140 || t.leader || t.segs || t.page === 0 && sheets.length > 5) continue
    const ratio = t.rows[0].size / body
    if (ratio >= 1.18) { t.level = ratio >= 1.7 ? 1 : ratio >= 1.35 ? 2 : 3; continue }
    if (!t.runs.every((r) => r.bold || !r.text.trim()) || /[.,;:]$/.test(s) || ratio < 0.95) continue
    const m = /^(?:(\d+(?:\.\d+)*)|([IVX]+)|([A-ZÇĞİÖŞÜ]))[.)]?\s/.exec(s)
    if (!m) { if (s === s.toLocaleUpperCase('tr') && s.length < 60 && t.align === 'center') t.level = 1; continue }
    const kind = m[2] ? 'R' : m[3] ? 'A' : `1${'.'.repeat(m[1].split('.').length - 1)}`
    if (!kinds.includes(kind)) kinds.push(kind)
    t.level = Math.min(6, kinds.indexOf(kind) + 1)
  }
}

/** Yazının baştan sayfa sonuna kadar dolmadığı, bilerek yeni sayfaya geçilen yerler. Ötekilerde yazı kendiliğinden akar. */
function breaks(sheets: Sheet[], starts: Set<number>): Set<number> {
  const out = new Set<number>()
  const high = (x: Item | undefined): number => !x ? 0 : !isText(x) ? x.heights.slice(0, 2).reduce((a, b) => a + b, 0) : x.segs?.some((s) => s.pic) ? x.rows[0].bottom - x.rows[0].top : Math.min(2, x.rows.length) * lineHeight(x)
  const gaps = new Map<string, number[]>()
  const kind = (t: Text): string => `${t.level} ${t.align} ${t.first > 3} ${!!t.segs}`
  for (const s of sheets) for (const t of s.items) if (isText(t) && !t.start) gaps.set(kind(t), [...gaps.get(kind(t)) ?? [], t.before])
  sheets.forEach((s, i) => {
    if (!i || starts.has(i)) return
    if (s.back.length || sheets[i - 1].back.length) { out.add(i); return }
    const [p, x] = [sheets[i - 1], s.items[0]]
    if (s.merged || p.merged) return
    const last = p.items.at(-1)
    if (isText(last) && last.joined) return
    const floor = Math.max(...sheets.filter((q) => Math.abs(q.height - s.height) < 2 && Math.abs(q.width - s.width) < 2).map((q) => q.low))
    // Başlık ve şekil, ardından gelenle birlikte taşınır.
    const need = high(x) + (isText(x) && (x.level || x.tie) ? high(s.items[1]) + (isText(s.items[1]) && s.items[1].level ? high(s.items[2]) : 0) + 14 : 0)
    // Yeni bölüm başlığı sayfa başındaysa orada kalır.
    const chapter = isText(x) && (x.level === 1 || x.before > 24)
    // Boş kalan yer büyükse sayfa numaraları kaymasın diye orada da yeni sayfaya geçilir.
    if (!x || !last || chapter || floor - p.low > Math.min(need + 24, s.height * 0.12)) { out.add(i); return }
    if (isText(x)) { const g = (gaps.get(kind(x)) ?? []).sort((a, b) => a - b); x.before = g[g.length >> 1] ?? x.before }
  })
  return out
}

export function docx(sheets: Sheet[]): Uint8Array {
  const media: Pic[] = []
  const parts: { name: string; kind: 'header' | 'footer'; xml: string }[] = []
  const cuts = sections(sheets)
  mend(sheets, new Set(cuts.map((c) => c.from)))
  headings(sheets)
  // Şeklin altındaki ya da tablonun üstündeki açıklama ondan ayrılmasın.
  for (const s of sheets) s.items.forEach((x, k) => { const n = s.items[k + 1]; if (isText(x) && n && (x.segs?.some((q) => q.pic) ? isText(n) && (n.align === 'center' || !!n.segs) : n.kind === 'grid' && x.rows.length < 4)) x.tie = true })
  const hard = breaks(sheets, new Set(cuts.map((c) => c.from)))
  const run = (r: Run): string => {
    const f = esc(r.font)
    const props = `<w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>${r.bold ? '<w:b/>' : ''}${r.italic ? '<w:i/>' : ''}${r.color !== '000000' ? `<w:color w:val="${r.color}"/>` : ''}<w:sz w:val="${Math.max(2, Math.round(r.size * 2))}"/>${r.under ? '<w:u w:val="single"/>' : ''}${r.rise ? `<w:vertAlign w:val="${r.rise > 0 ? 'superscript' : 'subscript'}"/>` : ''}</w:rPr>`
    return r.text.split('\t').map((t, i) => (i ? `<w:r>${props}<w:tab/></w:r>` : '') + (t ? `<w:r>${props}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>` : '')).join('')
  }
  const image = (p: Pic, most: number): string => {
    media.push(p)
    const k = Math.min(1, most / p.w)
    const [w, h, id] = [emu(p.w * k), emu(p.h * k), media.length]
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${id}" name="Resim ${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${pic(id, `i${id}`, w, h)}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  }
  /** Yazının arkasında, sayfaya göre yerleşen resim. */
  const behind = (p: Pic): string => {
    media.push(p)
    const [w, h, id] = [emu(p.w), emu(p.h), media.length]
    return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(p.x)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${emu(p.y)}</wp:posOffset></wp:positionV><wp:extent cx="${w}" cy="${h}"/><wp:wrapNone/><wp:docPr id="${id}" name="Zemin ${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${pic(id, `i${id}`, w, h)}</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`
  }
  const tab = '<w:r><w:tab/></w:r>'
  const pieces = (segs: Seg[], room: number): string => segs.map((s) => s.pic ? image(s.pic, room) : s.runs.map(run).join('')).join(tab)
  /** `room`: yazının sığdığı genişlik. */
  const text = (t: Text, room: number, first: boolean, section = ''): string => {
    const size = t.rows[0].size
    const line = t.pitch && !t.segs?.some((s) => s.pic) ? `w:line="${tw(t.pitch)}" w:lineRule="${t.pitch >= size * 1.12 ? 'atLeast' : 'exact'}"` : 'w:line="240" w:lineRule="auto"'
    const ends = t.segs && t.segs.length > 1 && !t.segs.at(-1)!.pic && room - (t.segs.at(-1)!.right - t.rows[0].x + t.left) < 3
    const tabs = t.leader ? [`<w:tab w:val="right" w:leader="dot" w:pos="${tw(room)}"/>`] : (t.tabs ?? []).map((x, i, all) => ends && i === all.length - 1 ? `<w:tab w:val="right" w:pos="${tw(room)}"/>` : `<w:tab w:val="left" w:pos="${tw(Math.max(1, x))}"/>`)
    const [left, start] = [tw(Math.min(t.left, room * 0.85)), tw(t.first)]
    const props = [t.level ? `<w:pStyle w:val="Heading${t.level}"/>` : '', t.tie ? '<w:keepNext/>' : '', first ? '<w:pageBreakBefore/>' : '', t.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${t.fill}"/>` : '', tabs.length ? `<w:tabs>${tabs.join('')}</w:tabs>` : '',
      `<w:spacing w:before="${tw(t.before)}" w:after="${tw(t.after)}" ${line}/>`,
      left || start || Math.abs(t.right) > 1 ? `<w:ind w:left="${left}"${Math.abs(t.right) > 1 ? ` w:right="${tw(Math.min(t.right, room * 0.6))}"` : ''}${start > 0 ? ` w:firstLine="${start}"` : start < 0 ? ` w:hanging="${Math.min(-start, left)}"` : ''}/>` : '',
      t.align === 'left' ? '' : `<w:jc w:val="${t.align}"/>`, section].join('')
    return `<w:p><w:pPr>${props}</w:pPr>${t.segs ? pieces(t.segs, room) : t.runs.map(run).join('') + (t.leader ? tab + t.leader.map(run).join('') : '')}</w:p>`
  }
  const tiny = (extra = '', before = 0, high = 1, inner = ''): string => `<w:p><w:pPr>${extra.startsWith('<w:page') ? extra : ''}<w:spacing w:before="${tw(before)}" w:after="0" w:line="${tw(high)}" w:lineRule="exact"/>${extra.startsWith('<w:sect') ? extra : ''}</w:pPr>${inner}</w:p>`
  const side = (name: string, on: boolean, color = 'auto'): string => `<w:${name} w:val="${on ? 'single' : 'nil'}"${on ? ' w:sz="4" w:space="0" w:color="' + color + '"' : ''}/>`
  const table = (g: Grid): string => {
    const w = g.widths.map(tw)
    const sum = (a: number, n: number): number => w.slice(a, a + n).reduce((x, y) => x + y, 0)
    const at = (r: number, c: number): Cell | undefined => g.cells.find((q) => r >= q.row && r < q.row + q.rows && c >= q.col && c < q.col + q.cols)
    const rows = g.heights.map((h, r) => {
      let out = ''
      for (let c = 0; c < w.length;) {
        const q = at(r, c)
        if (!q) { out += `<w:tc><w:tcPr><w:tcW w:w="${w[c]}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`; c++; continue }
        const top = q.row === r
        const [padL, padR] = q.inset ?? [g.pad, g.pad]
        const room = sum(q.col, q.cols) / 20 - padL - padR
        const tight = top ? Math.max(0, ...q.text.filter(isText).filter((t) => t.rows.length === 1).map((t) => t.rows[0].right - t.rows[0].x + t.left + 1 - room)) : 0
        const body = top && q.text.length ? q.text.map((t, k) => isText(t) ? text(t, room, false) : (t.before > 0.5 || (k && !isText(q.text[k - 1])) ? tiny('', Math.max(0, t.before - 1)) : '') + table(t) + (k === q.text.length - 1 ? tiny() : '')).join('') : '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:rPr><w:sz w:val="8"/></w:rPr></w:pPr></w:p>'
        out += `<w:tc><w:tcPr><w:tcW w:w="${sum(q.col, q.cols)}" w:type="dxa"/>${q.cols > 1 ? `<w:gridSpan w:val="${q.cols}"/>` : ''}${q.rows > 1 ? `<w:vMerge${top ? ' w:val="restart"' : ''}/>` : ''}<w:tcBorders>${side('top', q.sides[0] && top, g.color)}${side('left', q.sides[3], g.color)}${side('bottom', q.sides[2] && r === q.row + q.rows - 1, g.color)}${side('right', q.sides[1], g.color)}</w:tcBorders>${q.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${q.fill}"/>` : ''}${tight > 0 || q.inset ? `<w:tcMar><w:left w:w="${tw(padL)}" w:type="dxa"/><w:right w:w="${tw(Math.max(0, padR - tight))}" w:type="dxa"/></w:tcMar>` : ''}<w:vAlign w:val="${q.valign}"/></w:tcPr>${body}</w:tc>`
        c = q.col + q.cols
      }
      return `<w:tr>${g.loose || h > 300 ? '' : `<w:trPr><w:cantSplit/><w:trHeight w:val="${tw(h)}" w:hRule="atLeast"/></w:trPr>`}${out}</w:tr>`
    })
    return `<w:tbl><w:tblPr><w:tblW w:w="${sum(0, w.length)}" w:type="dxa"/><w:tblInd w:w="${tw(g.x)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${tw(g.pad)}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${tw(g.pad)}" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${w.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`
  }
  /** Üst ya da altbilgi satırları; sayfa numarası alan olarak yazılır. */
  const strip = (c: Section, which: 'head' | 'foot'): string => {
    const s = sheets[c.from]
    const rows = s[which]
    if (!rows.length) return ''
    const room = s.right - s.left
    const xml = rows.map((r, i) => {
      let runs: Run[] = r.segs.flatMap((q, k) => k ? [{ ...q.runs[0], text: '\t' }, ...q.runs] : q.runs)
      const mid = r.segs.length === 1 && Math.abs((r.x + r.right) / 2 - (s.left + s.right) / 2) < 12
      const end = !mid && r.segs.length === 1 && s.right - r.right < 6
      let body = ''
      if (c.number && c.side === which && c.number.row === i) {
        let at = 0
        runs = runs.map((q) => ({ ...q }))
        for (const q of runs) {
          const k = c.number.at - at
          if (k >= 0 && k < q.text.length) {
            const word = /^[\p{L}\d]+/u.exec(q.text.slice(k))?.[0] ?? ''
            const r1 = run({ ...q, text: word })
            body += run({ ...q, text: q.text.slice(0, k) }) + `<w:fldSimple w:instr=" PAGE ">${r1}</w:fldSimple>` + run({ ...q, text: q.text.slice(k + word.length) })
          } else body += run(q)
          at += q.text.length
        }
      } else body = runs.map(run).join('')
      const tabs = r.segs.slice(1).map((q, k, all) => k === all.length - 1 && q.right > (s.left + s.right) / 2 ? `<w:tab w:val="right" w:pos="${tw(Math.min(room, q.right - s.left))}"/>` : `<w:tab w:val="left" w:pos="${tw(Math.max(1, q.x - s.left))}"/>`).join('')
      return `<w:p><w:pPr>${tabs && `<w:tabs>${tabs}</w:tabs>`}<w:spacing w:before="0" w:after="0"/>${mid || end ? `<w:jc w:val="${mid ? 'center' : 'right'}"/>` : r.x - s.left > 3 ? `<w:ind w:left="${tw(r.x - s.left)}"/>` : ''}</w:pPr>${body}</w:p>`
    }).join('')
    return xml
  }
  const section = (c: Section, i: number): string => {
    const s = sheets[c.from]
    const own = sheets.slice(c.from, c.to + 1)
    const refs = (['head', 'foot'] as const).map((k) => {
      const kind = k === 'head' ? 'header' as const : 'footer' as const
      const xml = strip(c, k) || '<w:p/>'
      if (xml === '<w:p/>' && !cuts.slice(0, i).some((q) => sheets[q.from][k].length)) return ''
      const name = `${kind}${parts.length + 1}`
      parts.push({ name, kind, xml: `${XML}<w:${kind === 'header' ? 'hdr' : 'ftr'} ${NS}>${xml}</w:${kind === 'header' ? 'hdr' : 'ftr'}>` })
      return `<w:${kind}Reference w:type="default" r:id="${name}"/>`
    }).join('')
    const foot = Math.min(...own.flatMap((q) => q.foot.map((r) => q.height - r.bottom)), 36)
    const head = Math.min(...own.flatMap((q) => q.head.map((r) => r.top)), 36)
    // Tek sayfalık belge, Word'ün küçük ölçü farkları yüzünden ikinci sayfaya taşmasın.
    const free = s.height - Math.max(...own.map((q) => q.low)) - 7
    const fixed = own.every((_, k) => !k || hard.has(c.from + k))
    const bottom = Math.max(12, fixed ? Math.min(free * 0.6, 20) : free, ...own.flatMap((q) => q.foot.map((r) => q.height - r.top + 3)))
    return `<w:sectPr>${refs}<w:type w:val="nextPage"/><w:pgSz w:w="${tw(s.width)}" w:h="${tw(s.height)}"${s.width > s.height ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${tw(s.top)}" w:right="${tw(Math.max(0, s.width - s.right - 0.5))}" w:bottom="${tw(bottom)}" w:left="${tw(s.left)}" w:header="${tw(Math.max(0, head))}" w:footer="${tw(Math.max(0, foot))}" w:gutter="0"/>${c.number ? `<w:pgNumType w:fmt="${c.number.format}"${c.restart ? ` w:start="${c.number.value}"` : ''}/>` : ''}</w:sectPr>`
  }
  const body = cuts.map((c, n) => {
    const sect = section(c, n)
    const close = n < cuts.length - 1 ? sect : ''
    let out = ''
    for (let i = c.from; i <= c.to; i++) {
      const s = sheets[i]
      const room = s.right - s.left
      if (!s.items.length && !s.merged && !s.back.length && i > c.from && !sheets[i - 1].items.length) { out += tiny('<w:pageBreakBefore/>'); continue }
      if (s.back.length) out += tiny(hard.has(i) ? '<w:pageBreakBefore/>' : '', 0, 1, s.back.map(behind).join(''))
      s.items.forEach((x, k) => {
        const fresh = !k && hard.has(i) && !s.back.length
        const end = i === c.to && k === s.items.length - 1
        // Word yeni sayfanın başındaki aralığı atar; boşluk ayrı satırla korunur.
        if (isText(x)) { const gap = fresh && x.before > 6; if (gap) { out += tiny('<w:pageBreakBefore/>', 0, x.before); x.before = 0 } out += text(x, room, fresh && !gap, end ? close : ''); return }
        // Tablolar birleşmesin ve sayfa başında ya da bölüm sonunda yer bulsun diye araya görünmez bir satır girer.
        if (fresh || x.before > 0.5 || (k && !isText(s.items[k - 1])) || (!k && !fresh)) out += tiny(fresh ? '<w:pageBreakBefore/>' : '', Math.max(0, x.before - 1))
        out += table(x)
        if (end) out += tiny(close)
      })
      if (i === c.to && !s.items.length && close) out += tiny(close)
    }
    return out + (n === cuts.length - 1 ? sect : '')
  }).join('')
  const turkish = /[ğışİ]/.test(body)
  const main = [...new Map(sheets.flatMap((s) => s.items.filter(isText).flatMap((t) => t.runs)).reduce((m, r) => m.set(r.font, (m.get(r.font) ?? 0) + r.text.length), new Map<string, number>()))].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Arial'
  const styles = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${esc(main)}" w:hAnsi="${esc(main)}" w:eastAsia="${esc(main)}" w:cs="${esc(main)}"/><w:sz w:val="22"/><w:lang w:val="${turkish ? 'tr-TR' : 'en-US'}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3, 4, 5, 6].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join('')}</w:styles>`
  // Uyumluluk 15: belge "Uyumluluk Modu"nda açılmasın.
  const settings = `${XML}<w:settings ${W}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`
  return zip([['[Content_Types].xml', types([['word/document.xml', 'wordprocessingml.document.main'], ['word/styles.xml', 'wordprocessingml.styles'], ['word/settings.xml', 'wordprocessingml.settings'], ...parts.map((p): [string, string] => [`word/${p.name}.xml`, `wordprocessingml.${p.kind}`])])],
    ['_rels/.rels', rels([['r1', 'officeDocument', 'word/document.xml']])],
    ['word/document.xml', `${XML}<w:document ${NS}><w:body>${body}</w:body></w:document>`], ['word/styles.xml', styles], ['word/settings.xml', settings],
    ...parts.map((p): [string, string] => [`word/${p.name}.xml`, p.xml]),
    ['word/_rels/document.xml.rels', rels([['s', 'styles', 'styles.xml'], ['t', 'settings', 'settings.xml'], ...parts.map((p): [string, string, string] => [p.name, p.kind, `${p.name}.xml`]), ...media.map((p, i): [string, string, string] => [`i${i + 1}`, 'image', `media/i${i + 1}.${p.type}`])])],
    ...media.map((p, i): [string, Uint8Array] => [`word/media/i${i + 1}.${p.type}`, p.data])])
}
