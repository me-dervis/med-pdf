/** Belgenin sayfada görünmeyen içerikleri: ses ve video, JavaScript, XFA verisi, adlandırılmış hedefler. */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib'
import type { Report } from '../shared/tools'
import { annotations, decoded, plainName } from './content-scan'
import { eachDict, finish, load, type Env } from './jobs'

const N = PDFName.of
const text = (o: unknown): string => o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFStream ? decodeText(decoded(o)) : ''
const decodeText = (b: Uint8Array): string => b[0] === 0xfe && b[1] === 0xff ? new TextDecoder('utf-16be').decode(b) : new TextDecoder().decode(b)
const dict = (d: PDFDict | undefined, k: string): PDFDict | undefined => { const v = d?.lookup(N(k)); return v instanceof PDFDict ? v : undefined }

export interface Media { page: number; name: string; type: string; size: number; data?: Uint8Array }
const TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', flv: 'video/x-flv', mpg: 'video/mpeg', mpeg: 'video/mpeg', swf: 'application/x-shockwave-flash', u3d: 'model/u3d', prc: 'model/prc' }
const KINDS = new Set(['Movie', 'Sound', 'Screen', 'RichMedia', '3D'])
function sound(s: PDFStream): Uint8Array {
  const num = (k: string, d: number): number => s.dict.lookupMaybe(N(k), PDFNumber)?.asNumber() ?? d
  const [rate, channels, bits] = [num('R', 8000), num('C', 1), num('B', 8)]
  const kind = plainName(s.dict.lookup(N('E'))) || 'Raw'
  const raw = Buffer.from(decoded(s))
  const code = kind === 'muLaw' ? 7 : kind === 'ALaw' ? 6 : 1
  // PDF büyük uçlu yazar, WAV küçük uçlu ister; 8 bitte işaretli örnekler kaydırılır.
  if (code === 1 && bits === 16) { if (raw.length % 2) return wav(raw.subarray(0, -1).swap16(), rate, channels, bits, code); raw.swap16() }
  if (code === 1 && bits === 8 && kind === 'Signed') for (let i = 0; i < raw.length; i++) raw[i] ^= 0x80
  return wav(raw, rate, channels, bits, code)
}
function wav(raw: Buffer, rate: number, channels: number, bits: number, code: number): Uint8Array {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + raw.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(code, 20); h.writeUInt16LE(channels, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * bits / 8, 28); h.writeUInt16LE(channels * bits / 8, 32); h.writeUInt16LE(bits, 34); h.write('data', 36); h.writeUInt32LE(raw.length, 40)
  return Buffer.concat([h, raw])
}
/** `take` verilirse yalnızca o sıradaki ögenin baytları da döner. */
export async function media({ m }: Env, bytes: Uint8Array, take = -1): Promise<Media[]> {
  const doc = await load(m, bytes)
  const out: Media[] = []
  const seen = new Set<unknown>()
  const add = (page: number, name: string, type: string, get: () => Uint8Array, size: number): void => { const i = out.length; out.push({ page, name, type, size, ...(i === take && { data: get() }) }) }
  doc.getPages().forEach((p, page) => {
    for (const a of annotations(p)) {
      if (!KINDS.has(plainName(a.lookup(N('Subtype'))))) continue
      const walk = (o: PDFObject | undefined, deep: number): void => {
        const v = o instanceof PDFRef ? doc.context.lookup(o) : o
        if (deep > 14 || !v || seen.has(v)) return
        if (v instanceof PDFArray) { v.asArray().forEach((x) => walk(x, deep + 1)); return }
        const d = v instanceof PDFStream ? v.dict : v
        if (!(d instanceof PDFDict)) return
        seen.add(v)
        const ef = dict(d, 'EF')
        if (ef) {
          const s = ef.lookup(N('UF')) ?? ef.lookup(N('F'))
          if (s instanceof PDFStream && !seen.has(s)) { seen.add(s); const name = (text(d.lookup(N('UF'))) || text(d.lookup(N('F'))) || `icerik-${out.length + 1}`).split(/[\\/]/).pop()!; const b = decoded(s); add(page, name, TYPES[name.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', () => b, b.length) }
          return
        }
        for (const [k, x] of d.entries()) {
          const key = k.decodeText()
          if (['P', 'Parent', 'AP', 'Popup', 'AN', 'IRT'].includes(key)) continue
          const s = x instanceof PDFRef ? doc.context.lookup(x) : x
          if (key === 'Sound' && s instanceof PDFStream) { if (!seen.has(s)) { seen.add(s); const b = sound(s); add(page, `ses-${out.length + 1}.wav`, 'audio/wav', () => b, b.length) } }
          else if (key === '3DD' && s instanceof PDFStream) { if (!seen.has(s)) { seen.add(s); const t = plainName(s.dict.lookup(N('Subtype'))).toLowerCase() || 'u3d'; const b = decoded(s); add(page, `model-${out.length + 1}.${t}`, TYPES[t] ?? 'application/octet-stream', () => b, b.length) } }
          else walk(x, deep + 1)
        }
      }
      walk(a, 0)
    }
  })
  return out
}

const EVENTS: Record<string, string> = { K: 'tuşa basınca', F: 'biçimlendirme', V: 'doğrulama', C: 'hesap', E: 'fare girince', X: 'fare çıkınca', D: 'basınca', U: 'bırakınca', Fo: 'odaklanınca', Bl: 'odaktan çıkınca', O: 'açılınca', WC: 'kapanırken', WS: 'kaydederken', DS: 'kaydedince', WP: 'yazdırırken', DP: 'yazdırınca', A: 'tıklayınca' }
export async function scripts({ m }: Env, bytes: Uint8Array): Promise<Report> {
  const doc = await load(m, bytes)
  const found: { where: string; page?: number; code: string }[] = []
  const seen = new Set<unknown>()
  const take = (o: unknown, where: string, page?: number): void => {
    if (!(o instanceof PDFDict) || seen.has(o)) return
    if (plainName(o.lookup(N('S'))) === 'JavaScript') { seen.add(o); found.push({ where, page, code: text(o.lookup(N('JS'))) }) }
    const next = o.lookup(N('Next'))
    if (next instanceof PDFArray) next.asArray().forEach((x) => take(doc.context.lookup(x as PDFRef), where, page)); else if (next instanceof PDFDict) take(next, where, page)
  }
  const events = (d: PDFDict | undefined, where: string, page?: number): void => { for (const [k, v] of dict(d, 'AA')?.entries() ?? []) take(v instanceof PDFRef ? doc.context.lookup(v) : v, `${where}, ${EVENTS[k.decodeText()] ?? k.decodeText()}`, page) }
  for (const [name, v] of tree(doc, 'JavaScript')) take(v, `Belge açılırken: ${name}`)
  take(doc.catalog.lookup(N('OpenAction')), 'Belge açılınca')
  events(doc.catalog, 'Belge')
  doc.getPages().forEach((p, page) => {
    events(p.node, 'Sayfa', page)
    for (const a of annotations(p)) {
      const up = dict(a, 'Parent')
      const name = text(a.lookup(N('T'))) || text(up?.lookup(N('T')))
      const where = name ? `“${name}” alanı` : 'Bağlantı ya da not'
      take(a.lookup(N('A')), `${where}, tıklayınca`, page); events(a, where, page); events(up, where, page)
    }
  })
  eachDict(doc, (d) => take(d, 'Başka bir yerde'))
  const lines: Report['lines'] = found.map((f) => ({ text: `${f.where} (${f.code.length} karakter)`, page: f.page, state: 'info' }))
  return { title: found.length ? `${found.length} JavaScript parçası` : 'JavaScript yok', lines: found.length ? [{ text: 'MED-PDF bunları çalıştırmaz. Tanıdığı hesap kalıplarını kendi yapar.' }, ...lines] : [{ text: 'Belgede çalıştırılabilir betik bulunmadı.', state: 'ok' }],
    ...(found.length && { text: found.map((f) => `// ${f.where}${f.page === undefined ? '' : `, sayfa ${f.page + 1}`}\n${f.code}`).join('\n\n') }) }
}

/** XFA formunun verisi ya da bütünü. */
export async function xfa({ m }: Env, bytes: Uint8Array, whole: boolean): Promise<Uint8Array | null> {
  const doc = await load(m, bytes)
  const x = dict(doc.catalog, 'AcroForm')?.lookup(N('XFA'))
  if (x instanceof PDFStream) { const all = Buffer.from(decoded(x)); if (whole) return all; const s = all.toString('utf8'); const d = /<xfa:datasets[\s\S]*<\/xfa:datasets>/.exec(s)?.[0]; return d ? Buffer.from(d, 'utf8') : null }
  if (!(x instanceof PDFArray)) return null
  const parts: Uint8Array[] = []
  for (let i = 0; i + 1 < x.size(); i += 2) { const s = x.lookup(i + 1); if (s instanceof PDFStream && (whole || text(x.lookup(i)) === 'datasets')) parts.push(decoded(s)) }
  return parts.length ? Buffer.concat(parts) : null
}

/** Ad ağacındaki bütün kayıtlar. */
function tree(doc: PDFDocument, key: string): [string, unknown][] {
  const out: [string, unknown][] = []
  const seen = new Set<unknown>()
  const walk = (d: PDFDict | undefined): void => {
    if (!d || seen.has(d)) return
    seen.add(d)
    const names = d.lookup(N('Names'))
    if (names instanceof PDFArray) for (let i = 0; i + 1 < names.size(); i += 2) out.push([text(names.lookup(i)), names.lookup(i + 1)])
    const kids = d.lookup(N('Kids'))
    if (kids instanceof PDFArray) kids.asArray().forEach((k) => { const v = doc.context.lookup(k as PDFRef); if (v instanceof PDFDict) walk(v) })
  }
  walk(dict(dict(doc.catalog, 'Names'), key))
  return out
}
function destinations(doc: PDFDocument): { name: string; dest: PDFArray; page: number }[] {
  const pages = new Map(doc.getPages().map((p, i) => [p.ref, i]))
  const old = dict(doc.catalog, 'Dests')
  const all: [string, unknown][] = [...tree(doc, 'Dests'), ...(old?.entries().map(([k, v]): [string, unknown] => [k.decodeText(), v instanceof PDFRef ? doc.context.lookup(v) : v]) ?? [])]
  return all.flatMap(([name, v]) => {
    const dest = v instanceof PDFDict ? v.lookup(N('D')) : v
    if (!(dest instanceof PDFArray) || !dest.size()) return []
    const p = dest.get(0)
    return [{ name, dest, page: p instanceof PDFRef ? pages.get(p) ?? -1 : p instanceof PDFNumber ? p.asNumber() : -1 }]
  })
}
export async function dests({ m }: Env, bytes: Uint8Array): Promise<Report> {
  const list = destinations(await load(m, bytes)).sort((a, b) => a.page - b.page || a.name.localeCompare(b.name, 'tr'))
  return { title: list.length ? `${list.length} adlandırılmış hedef` : 'Adlandırılmış hedef yok', lines: list.length ? list.slice(0, 2000).map((d) => d.page < 0 ? { text: `${d.name}: sayfası bulunamadı`, state: 'bad' } : { text: d.name, page: d.page }) : [{ text: 'Belgenin bir yerine ad verirsen dışarıdan dosya.pdf#ad biçiminde o yere bağlantı kurulabilir.' }] }
}
export async function addDest({ m }: Env, bytes: Uint8Array, name: string, page: number, y: number): Promise<Uint8Array> {
  const doc = await load(m, bytes)
  const c = doc.context
  const all = destinations(doc)
  if (all.some((d) => d.name === name)) throw new Error('Bu adla bir hedef zaten var.')
  const p = doc.getPage(page)
  const box = p.getCropBox()
  // Dönük sayfada üst kenar başka bir eksene denk gelir; orada sayfanın bütünü gösterilir.
  const dest = p.getRotation().angle % 360 ? c.obj([p.ref, 'Fit']) : c.obj([p.ref, 'XYZ', PDFNull, box.y + box.height - y, PDFNull])
  const rows = [...all.map((d) => [d.name, d.dest] as const), [name, dest as PDFArray] as const].map(([n, d]) => ({ key: PDFHexString.fromText(n), d }))
  rows.sort((a, b) => Buffer.compare(Buffer.from(a.key.asBytes()), Buffer.from(b.key.asBytes())))
  const names = dict(doc.catalog, 'Names') ?? (c.obj({}) as PDFDict)
  doc.catalog.set(N('Names'), names)
  names.set(N('Dests'), c.register(c.obj({ Names: rows.flatMap((r) => [r.key, r.d]) })))
  doc.catalog.delete(N('Dests'))
  return finish(m, doc)
}
