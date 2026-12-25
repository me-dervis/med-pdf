/** Sayfa düzenini Word, Excel, PowerPoint, HTML, RTF ve düz yazı olarak yazar. Biçimler açık belgelenmiştir (ECMA-376, RTF 1.9). */
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { textOf, type Block, type Layout, type Para, type Picture, type Span, type Table } from './layout'

export function zip(files: [string, string | Uint8Array][]): Uint8Array {
  const parts: Buffer[] = []
  const dir: Buffer[] = []
  let at = 0
  for (const [name, body] of files) {
    const raw = Buffer.from(body as Uint8Array)
    const packed = deflateRawSync(raw)
    const n = Buffer.from(name)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0x21, 12)
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42)
    parts.push(h, n, packed); dir.push(c, n)
    at += 30 + n.length + packed.length
  }
  const size = dir.reduce((s, b) => s + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...dir, end])
}
const esc = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = (list: [string, string, string][]): string => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, to]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${to}"/>`).join('')}</Relationships>`
const types = (over: [string, string][]): string => `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>${over.map(([p, t]) => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`).join('')}</Types>`
const tw = (pt: number): number => Math.round(pt * 20)
const emu = (pt: number): number => Math.round(pt * 12700)
const pic = (id: number, rel: string, w: number, h: number, x = 0, y = 0): string => `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="Resim ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`

export function docx(pages: Layout[]): Uint8Array {
  const media: Uint8Array[] = []
  const first = pages[0]
  const xs = pages.flatMap((p) => p.blocks.filter((b) => b.kind !== 'image').map((b) => b.x))
  const margin = Math.min(90, Math.max(28, xs.length ? Math.min(...xs) : 56))
  const room = first.width - 2 * margin
  const run = (s: Span): string => `<w:r><w:rPr>${s.bold ? '<w:b/>' : ''}${s.italic ? '<w:i/>' : ''}${s.color !== '000000' ? `<w:color w:val="${s.color}"/>` : ''}<w:sz w:val="${Math.max(2, Math.round(s.size * 2))}"/></w:rPr><w:t xml:space="preserve">${esc(s.text)}</w:t></w:r>`
  const block = (b: Block): string => {
    if (b.kind === 'para') {
      const indent = b.align === 'left' && b.x - margin > 12 ? `<w:ind w:left="${tw(Math.min(b.x - margin, room * 0.7))}"/>` : ''
      return `<w:p><w:pPr>${b.level ? `<w:pStyle w:val="Heading${b.level}"/>` : ''}<w:spacing w:after="${tw(Math.min(12, b.lines[0].size * 0.5))}"/>${indent}${b.align === 'left' ? '' : `<w:jc w:val="${b.align}"/>`}</w:pPr>${b.spans.map(run).join('')}</w:p>`
    }
    if (b.kind === 'table') {
      const s = Math.min(1, room / b.widths.reduce((x, y) => x + y, 0))
      const w = b.widths.map((x) => tw(x * s))
      return `<w:tbl><w:tblPr><w:tblW w:w="${w.reduce((x, y) => x + y, 0)}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((k) => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')}</w:tblBorders></w:tblPr><w:tblGrid>${w.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>${b.rows.map((r) =>
        `<w:tr>${r.map((c, i) => `<w:tc><w:tcPr><w:tcW w:w="${w[i]}" w:type="dxa"/></w:tcPr><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${esc(c)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl><w:p/>`
    }
    media.push(b.png)
    const k = Math.min(1, room / b.w, (first.height - 2 * margin - 40) / b.h)
    const [w, h, id] = [emu(b.w * k), emu(b.h * k), media.length]
    return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${id}" name="Resim ${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${pic(id, `i${id}`, w, h)}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  }
  const body = pages.map((p, i) => (i ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '') + p.blocks.map(block).join('')).join('')
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const doc = `${XML}<w:document ${W} xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="${tw(first.width)}" w:h="${tw(first.height)}"${first.width > first.height ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${tw(margin)}" w:right="${tw(margin)}" w:bottom="${tw(margin)}" w:left="${tw(margin)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`
  const styles = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join('')}</w:styles>`
  return zip([['[Content_Types].xml', types([['word/document.xml', 'wordprocessingml.document.main'], ['word/styles.xml', 'wordprocessingml.styles']])],
    ['_rels/.rels', rels([['r1', 'officeDocument', 'word/document.xml']])], ['word/document.xml', doc], ['word/styles.xml', styles],
    ['word/_rels/document.xml.rels', rels([['s', 'styles', 'styles.xml'], ...media.map((_, i): [string, string, string] => [`i${i + 1}`, 'image', `media/i${i + 1}.png`])])],
    ...media.map((b, i): [string, Uint8Array] => [`word/media/i${i + 1}.png`, b])])
}

/** "1.234,56" gibi metinleri sayıya çevirir. Kimlik ve telefon numarası gibi uzun ya da sıfırla başlayan diziler yazı kalır. */
export function numberOf(s: string, comma: boolean): { value: number; percent: boolean; digits: number } | null {
  const [g, d] = comma ? ['.', ','] : [',', '.']
  const m = new RegExp(`^(\\(?[-−]?)(\\d{1,3}(?:\\${g}\\d{3})+|\\d+)(?:\\${d}(\\d+))?(\\)?)\\s*(%)?$|^%\\s*(\\d+)(?:\\${d}(\\d+))?$`).exec(s.trim())
  if (!m) return null
  const whole = (m[2] ?? m[6]).replaceAll(g, '')
  const part = m[3] ?? m[7] ?? ''
  if ((whole.length > 1 && whole[0] === '0') || whole.length + part.length > 15 || (whole.length > 9 && !m[2]?.includes(g) && !part)) return null
  const percent = !!m[5] || m[6] !== undefined
  if ((m[1] ?? '').startsWith('(') !== (m[4] === ')')) return null
  return { value: Number(`${whole}.${part || 0}`) * (m[1] ? -1 : 1) / (percent ? 100 : 1), percent, digits: part.length }
}
export function xlsx(pages: Layout[], comma: boolean): Uint8Array {
  const col = (n: number): string => (n >= 26 ? col(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26))
  const sheet = (p: Layout): string => {
    const rows: string[][] = p.blocks.flatMap((b, i) => b.kind === 'table' ? [...(i ? [[]] : []), ...b.rows, []] : b.kind === 'para' ? [[textOf(b).trim()]] : [])
    const wide: number[] = []
    for (const b of p.blocks) if (b.kind === 'table') b.rows.forEach((r) => r.forEach((c, i) => { wide[i] = Math.min(60, Math.max(wide[i] ?? 9, c.length + 2)) }))
    const cell = (c: string, x: number, y: number): string => {
      if (!c) return ''
      const n = numberOf(c, comma)
      const at = `${col(x)}${y + 1}`
      return n ? `<c r="${at}" s="${n.percent ? 3 : n.digits === 2 || c.includes(comma ? '.' : ',') ? n.digits ? 2 : 4 : 0}"><v>${n.value}</v></c>` : `<c r="${at}" t="inlineStr"><is><t xml:space="preserve">${esc(c)}</t></is></c>`
    }
    return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${wide.length ? `<cols>${[...wide].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w ?? 9}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.map((r, y) => r.length ? `<row r="${y + 1}">${r.map((c, x) => cell(c, x, y)).join('')}</row>` : '').join('')}</sheetData></worksheet>`
  }
  const S = 'spreadsheetml.'
  const styles = `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf/><xf numFmtId="4" applyNumberFormat="1"/><xf numFmtId="10" applyNumberFormat="1"/><xf numFmtId="3" applyNumberFormat="1"/></cellXfs></styleSheet>`
  return zip([['[Content_Types].xml', types([['xl/workbook.xml', `${S}sheet.main`], ['xl/styles.xml', `${S}styles`], ...pages.map((_, i): [string, string] => [`xl/worksheets/s${i + 1}.xml`, `${S}worksheet`])])],
    ['_rels/.rels', rels([['r1', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${pages.map((_, i) => `<sheet name="Sayfa ${i + 1}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/styles.xml', styles], ['xl/_rels/workbook.xml.rels', rels([...pages.map((_, i): [string, string, string] => [`r${i + 1}`, 'worksheet', `worksheets/s${i + 1}.xml`]), ['s', 'styles', 'styles.xml']])],
    ...pages.map((p, i): [string, string] => [`xl/worksheets/s${i + 1}.xml`, sheet(p)])])
}

/** Her sayfa bir slayt: yazılar kutu, geri kalan her şey arka plan resmi. */
export function pptx(pages: (Layout & { back: Uint8Array })[]): Uint8Array {
  const N = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`
  const { width: W, height: H } = pages[0]
  const tree = (s: string): string => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${s}</p:spTree></p:cSld>`
  const slide = (p: Layout): string => {
    const k = Math.min(W / p.width, H / p.height)
    const box = (id: number, x: number, y: number, w: number, h: number, paras: string, one = false): string => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Yazı ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x * k)}" y="${emu(y * k)}"/><a:ext cx="${emu(w * k)}" cy="${emu(h * k)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="${one ? 'none' : 'square'}" lIns="0" tIns="0" rIns="0" bIns="0"><a:noAutofit/></a:bodyPr>${paras}</p:txBody></p:sp>`
    const run = (s: Span): string => `<a:r><a:rPr lang="tr-TR" sz="${Math.min(400000, Math.max(100, Math.round(s.size * k * 100)))}"${s.bold ? ' b="1"' : ''}${s.italic ? ' i="1"' : ''}><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>${esc(s.text)}</a:t></a:r>`
    let id = 2
    const texts = p.blocks.flatMap((b) => b.kind === 'para'
      ? [box(++id, b.x, b.y, b.w * 1.04 + 4, b.h, `<a:p><a:pPr algn="${{ left: 'l', center: 'ctr', right: 'r' }[b.align]}"/>${b.spans.map(run).join('')}</a:p>`, b.lines.length === 1)]
      : b.kind === 'table' ? b.rows.flatMap((r, y) => { let x = b.x; return r.flatMap((c, i) => { const at = x; x += b.widths[i]; return c ? [box(++id, at, b.y + (b.h / b.rows.length) * y, b.widths[i], b.h / b.rows.length, `<a:p>${run({ text: c, size: Math.min(11, (b.h / b.rows.length) * 0.7), bold: false, italic: false, color: '000000' })}</a:p>`)] : [] }) }) : [])
    return `${XML}<p:sld ${N}>${tree(`<p:pic><p:nvPicPr><p:cNvPr id="2" name="Arka plan"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="r2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(p.width * k)}" cy="${emu(p.height * k)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>${texts.join('')}`)}</p:sld>`
  }
  const P = 'presentationml.'
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
  const theme = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="MED-PDF"><a:themeElements><a:clrScheme name="M">${Object.entries({ dk1: '000000', lt1: 'FFFFFF', dk2: '143C2E', lt2: 'EEF3EF', accent1: '2F6F55', accent2: 'DCB762', accent3: '4F9E72', accent4: '8A6D2B', accent5: '35597A', accent6: 'A4483B', hlink: '1F5FA8', folHlink: '6B4C8A' }).map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join('')}</a:clrScheme><a:fontScheme name="M"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="M"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${`<a:ln w="9525">${fill}</a:ln>`.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
  return zip([['[Content_Types].xml', types([['ppt/presentation.xml', `${P}presentation.main`], ['ppt/slideMasters/m.xml', `${P}slideMaster`], ['ppt/slideLayouts/l.xml', `${P}slideLayout`], ['ppt/theme/t.xml', 'theme'], ...pages.map((_, i): [string, string] => [`ppt/slides/s${i + 1}.xml`, `${P}slide`])])],
    ['_rels/.rels', rels([['r1', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', `${XML}<p:presentation ${N}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="m"/></p:sldMasterIdLst><p:sldIdLst>${pages.map((_, i) => `<p:sldId id="${256 + i}" r:id="r${i + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${emu(W)}" cy="${emu(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels([['m', 'slideMaster', 'slideMasters/m.xml'], ...pages.map((_, i): [string, string, string] => [`r${i + 1}`, 'slide', `slides/s${i + 1}.xml`]), ['t', 'theme', 'theme/t.xml']])],
    ['ppt/slideMasters/m.xml', `${XML}<p:sldMaster ${N}>${tree('')}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="r1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/m.xml.rels', rels([['r1', 'slideLayout', '../slideLayouts/l.xml'], ['r2', 'theme', '../theme/t.xml']])],
    ['ppt/slideLayouts/l.xml', `${XML}<p:sldLayout ${N} type="blank">${tree('')}</p:sldLayout>`], ['ppt/slideLayouts/_rels/l.xml.rels', rels([['r1', 'slideMaster', '../slideMasters/m.xml']])], ['ppt/theme/t.xml', theme],
    ...pages.flatMap((p, i): [string, string | Uint8Array][] => [[`ppt/slides/s${i + 1}.xml`, slide(p)], [`ppt/slides/_rels/s${i + 1}.xml.rels`, rels([['r1', 'slideLayout', '../slideLayouts/l.xml'], ['r2', 'image', `../media/b${i + 1}.jpg`]])], [`ppt/media/b${i + 1}.jpg`, p.back]])])
}

export function html(pages: Layout[], title: string): string {
  const span = (s: Span): string => { let t = esc(s.text); if (s.bold) t = `<strong>${t}</strong>`; if (s.italic) t = `<em>${t}</em>`; return s.color === '000000' ? t : `<span style="color:#${s.color}">${t}</span>` }
  const block = (b: Block): string => b.kind === 'para' ? ((t) => `<${t}${b.align === 'left' ? '' : ` style="text-align:${b.align}"`}>${b.spans.map(span).join('').trim()}</${t}>`)(b.level ? `h${b.level}` : 'p')
    : b.kind === 'table' ? `<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('\n')}</table>`
      : `<img alt="" width="${Math.round(b.w * 4 / 3)}" src="data:image/png;base64,${Buffer.from(b.png).toString('base64')}">`
  return `<!doctype html>\n<html lang="tr">\n<head>\n<meta charset="utf-8">\n<title>${esc(title)}</title>\n<style>body{max-width:50rem;margin:2rem auto;padding:0 1rem;font:1rem/1.55 Arial,sans-serif}table{border-collapse:collapse;margin:1rem 0}td{border:1px solid #bbb;padding:.3rem .6rem;vertical-align:top}img{max-width:100%;height:auto}section+section{border-top:1px solid #ccc;margin-top:2rem;padding-top:1rem}</style>\n</head>\n<body>\n${pages.map((p) => `<section>\n${p.blocks.map(block).join('\n')}\n</section>`).join('\n')}\n</body>\n</html>\n`
}

export function rtf(pages: Layout[]): string {
  const t = (s: string): string => [...s].map((c) => { const n = c.codePointAt(0)!; return c === '\\' || c === '{' || c === '}' ? `\\${c}` : n < 128 ? c : n > 0xffff ? '?' : `\\u${n > 32767 ? n - 65536 : n}?` }).join('')
  const colors: string[] = []
  const para = (b: Para): string => `\\pard${{ left: '\\ql', center: '\\qc', right: '\\qr' }[b.align]}\\sa120 ${b.spans.map((s) => {
    if (!colors.includes(s.color)) colors.push(s.color)
    return `{\\fs${Math.round(s.size * 2)}${s.bold ? '\\b' : ''}${s.italic ? '\\i' : ''}\\cf${colors.indexOf(s.color) + 1} ${t(s.text)}}`
  }).join('')}\\par\n`
  const table = (b: Table): string => b.rows.map((r) => { let x = 0; return `\\trowd\\trgaph60 ${b.widths.map((w) => `\\clbrdrt\\brdrs\\clbrdrl\\brdrs\\clbrdrb\\brdrs\\clbrdrr\\brdrs\\cellx${tw(x += w)}`).join('')}\n${r.map((c) => `\\pard\\intbl\\fs20 ${t(c)}\\cell`).join(' ')}\\row\n` }).join('') + '\\pard\\par\n'
  const image = (b: Picture): string => `\\pard{\\pict\\pngblip\\picw${b.pw}\\pich${b.ph}\\picwgoal${tw(b.w)}\\pichgoal${tw(b.h)}\n${Buffer.from(b.png).toString('hex')}}\\par\n`
  const body = pages.map((p) => p.blocks.map((b) => b.kind === 'para' ? para(b) : b.kind === 'table' ? table(b) : image(b)).join('')).join('\\page\n')
  const { width, height } = pages[0]
  return `{\\rtf1\\ansi\\ansicpg1254\\deff0{\\fonttbl{\\f0\\fswiss Arial;}}{\\colortbl;${colors.map((c) => `\\red${parseInt(c.slice(0, 2), 16)}\\green${parseInt(c.slice(2, 4), 16)}\\blue${parseInt(c.slice(4), 16)};`).join('')}}\n\\paperw${tw(width)}\\paperh${tw(height)}\\margl1100\\margr1100\\margt1100\\margb1100\\f0\n${body}}`
}
export const plainText = (pages: Layout[]): string => pages.map((p) => p.blocks.flatMap((b) => b.kind === 'para' ? [textOf(b).trim()] : b.kind === 'table' ? b.rows.map((r) => r.join('\t')) : []).join('\r\n')).join('\r\n\r\n')

/** Ondalığı virgül olan belgede ayırıcı noktalı virgüldür; Türkçe Excel böyle açar. */
export function csv(pages: Layout[], comma: boolean): string {
  const sep = comma ? ';' : ','
  // Hücre başındaki = + - @, tablo programında formül olarak çalışmasın.
  const cell = (c: string): string => { const v = /^[=+\-@]/.test(c) && !numberOf(c, comma) ? `'${c}` : c; return /["\r\n]/.test(v) || v.includes(sep) ? `"${v.replaceAll('"', '""')}"` : v }
  return pages.flatMap((p) => p.blocks.flatMap((b) => b.kind === 'table' ? b.rows : b.kind === 'para' ? [[textOf(b).trim()]] : [])).map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n'
}
export function markdown(pages: Layout[]): string {
  const safe = (t: string): string => t.replace(/([\\`*_[\]<>])/g, '\\$1')
  const span = (s: Span): string => { const [, a, t, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(s.text)!; const w = `${s.bold ? '**' : ''}${s.italic ? '*' : ''}`; return t ? `${a}${w}${safe(t)}${[...w].reverse().join('')}${z}` : s.text }
  const row = (r: string[]): string => `| ${r.map((c) => safe(c).replaceAll('|', '\\|').replace(/\s+/g, ' ')).join(' | ')} |`
  return pages.map((p) => p.blocks.flatMap((b) => {
    if (b.kind === 'table') return [[row(b.rows[0]), row(b.rows[0].map(() => '---')), ...b.rows.slice(1).map(row)].join('\n')]
    if (b.kind !== 'para') return []
    return [b.level ? `${'#'.repeat(b.level)} ${safe(textOf(b).trim())}` : b.spans.map(span).join('').trim().replace(/^(\d+)\. /, '$1\\. ').replace(/^([-+#]) /, '\\$1 ')]
  }).join('\n\n')).join('\n\n---\n\n') + '\n'
}
export function xml(pages: Layout[], title: string): string {
  const block = (b: Block): string => b.kind === 'para' ? `    <${b.level ? `baslik duzey="${b.level}"` : 'paragraf'}>${esc(textOf(b).trim())}</${b.level ? 'baslik' : 'paragraf'}>`
    : b.kind === 'table' ? `    <tablo>\n${b.rows.map((r) => `      <satir>${r.map((c) => `<hucre>${esc(c)}</hucre>`).join('')}</satir>`).join('\n')}\n    </tablo>` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>\n<belge ad="${esc(title)}">\n${pages.map((p, i) => `  <sayfa no="${i + 1}">\n${p.blocks.map(block).filter(Boolean).join('\n')}\n  </sayfa>`).join('\n')}\n</belge>\n`
}

/** Çok sayfalı, sıkıştırılmış RGB TIFF. */
export function tiff(pages: { width: number; height: number; data: Uint8Array }[], dpi: number): Uint8Array {
  const parts: Buffer[] = [Buffer.from('49492a0000000000', 'hex')]
  let at = 8
  let link = { part: 0, offset: 4 }
  for (const p of pages) {
    const rgb = Buffer.alloc(p.width * p.height * 3)
    for (let i = 0, o = 0; i < p.data.length; i += 4) { rgb[o++] = p.data[i]; rgb[o++] = p.data[i + 1]; rgb[o++] = p.data[i + 2] }
    let z = deflateSync(rgb)
    if (z.length % 2) z = Buffer.concat([z, Buffer.alloc(1)])
    const start = at
    const extra = Buffer.alloc(22)
    const ex = start + z.length
    ;[8, 8, 8].forEach((v, i) => extra.writeUInt16LE(v, i * 2))
    extra.writeUInt32LE(dpi, 6); extra.writeUInt32LE(1, 10)
    const tags = [[256, 4, 1, p.width], [257, 4, 1, p.height], [258, 3, 3, ex], [259, 3, 1, 8], [262, 3, 1, 2], [273, 4, 1, start], [277, 3, 1, 3], [278, 4, 1, p.height], [279, 4, 1, z.length], [282, 5, 1, ex + 6], [283, 5, 1, ex + 6], [296, 3, 1, 2]]
    const ifd = Buffer.alloc(6 + tags.length * 12)
    ifd.writeUInt16LE(tags.length, 0)
    tags.forEach(([tag, type, n, v], i) => { const o = 2 + i * 12; ifd.writeUInt16LE(tag, o); ifd.writeUInt16LE(type, o + 2); ifd.writeUInt32LE(n, o + 4); if (type === 3 && n === 1) ifd.writeUInt16LE(v, o + 8); else ifd.writeUInt32LE(v, o + 8) })
    parts[link.part].writeUInt32LE(ex + 22, link.offset)
    parts.push(z, extra, ifd)
    link = { part: parts.length - 1, offset: ifd.length - 4 }
    at = ex + 22 + ifd.length
  }
  return Buffer.concat(parts)
}

/** Sayfa görüntülerinden PostScript; tek sayfa EPS olarak da geçerlidir. */
export function postscript(pages: { w: number; h: number; pw: number; ph: number; jpg: Uint8Array }[], eps: boolean): string {
  const a85 = (b: Uint8Array): string => {
    let s = ''
    for (let i = 0; i < b.length; i += 4) {
      const n = Math.min(4, b.length - i)
      let v = 0
      for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? b[i + k] : 0)
      if (v === 0 && n === 4) { s += 'z'; continue }
      let g = ''
      for (let k = 0; k < 5; k++) { g = String.fromCharCode(33 + (v % 85)) + g; v = Math.floor(v / 85) }
      s += g.slice(0, n + 1)
    }
    return `${s.replace(/.{100}/g, '$&\n')}~>`
  }
  const box = (p: { w: number; h: number }): string => `0 0 ${Math.ceil(p.w)} ${Math.ceil(p.h)}`
  return `%!PS-Adobe-3.0${eps ? ' EPSF-3.0' : ''}\n%%BoundingBox: ${box(pages[0])}\n%%LanguageLevel: 2\n%%Pages: ${pages.length}\n%%EndComments\n${pages.map((p, i) => `%%Page: ${i + 1} ${i + 1}\n${eps ? '' : `<< /PageSize [${p.w} ${p.h}] >> setpagedevice\n`}gsave\n${p.w} ${p.h} scale\n/DeviceRGB setcolorspace\n<< /ImageType 1 /Width ${p.pw} /Height ${p.ph} /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [${p.pw} 0 0 -${p.ph} 0 ${p.ph}]\n/DataSource currentfile /ASCII85Decode filter /DCTDecode filter >> image\n${a85(p.jpg)}\ngrestore\nshowpage\n`).join('')}%%EOF\n`
}
