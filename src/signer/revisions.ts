import { inflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFObjectParser, PDFRawStream, PDFRef } from '@cantoo/pdf-lib'
import { noEvidence, type Evidence } from './revocation'

/** none: ekleme yok; validation: yalnızca doğrulama verisi; signature: yeni imza; other: başka değişiklik ya da çözülemeyen ekleme */
export type Later = 'none' | 'validation' | 'signature' | 'other'
type Doc = PDFDocument
type Ctx = Doc['context']
const N = (s: string): PDFName => PDFName.of(s)
export const loadPdf = (b: Uint8Array): Promise<Doc> => PDFDocument.load(b, { updateMetadata: false, ignoreEncryption: true, preserveXFA: true })

/** Belgeye eklenmiş uzun süreli doğrulama verisi (DSS). */
export function readDss(doc: Doc): Evidence {
  const ev = noEvidence()
  const dss = doc.catalog.lookup(N('DSS'))
  if (!(dss instanceof PDFDict)) return ev
  for (const [key, list] of [['Certs', ev.certs], ['OCSPs', ev.ocsps], ['CRLs', ev.crls]] as const) {
    const a = dss.lookup(N(key))
    if (!(a instanceof PDFArray)) continue
    for (let i = 0; i < Math.min(a.size(), 200); i++) {
      const s = a.lookup(i)
      try { if (s instanceof PDFRawStream) list.push(content(s)) } catch { /* okunamayan kanıt yok sayılır */ }
    }
  }
  return ev
}

const num = (d: PDFDict, k: string): number | undefined => { const v = d.get(N(k)); return v instanceof PDFNumber ? v.asNumber() : undefined }

function content(s: PDFRawStream): Buffer {
  const raw = Buffer.from(s.contents)
  let f = s.dict.get(N('Filter'))
  let parms = s.dict.get(N('DecodeParms'))
  if (f instanceof PDFArray) { if (f.size() > 1) throw new Error('Desteklenmeyen süzgeç'); f = f.size() ? f.get(0) : undefined }
  if (parms instanceof PDFArray) parms = parms.get(0)
  if (!f) return raw
  if (f !== N('FlateDecode')) throw new Error('Desteklenmeyen süzgeç')
  const data = inflateSync(raw, { maxOutputLength: 64 << 20 })
  const predictor = parms instanceof PDFDict ? num(parms, 'Predictor') ?? 1 : 1
  if (predictor === 1) return data
  if (predictor < 10 || (num(parms as PDFDict, 'Colors') ?? 1) !== 1 || (num(parms as PDFDict, 'BitsPerComponent') ?? 8) !== 8) throw new Error('Desteklenmeyen öngörücü')
  const w = num(parms as PDFDict, 'Columns') ?? 1
  const out = Buffer.alloc(Math.floor(data.length / (w + 1)) * w)
  for (let r = 0; r * w < out.length; r++) for (let x = 0; x < w; x++) {
    const a = x ? out[r * w + x - 1] : 0
    const b = r ? out[(r - 1) * w + x] : 0
    const c = x && r ? out[(r - 1) * w + x - 1] : 0
    const p = a + b - c
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
    const type = data[r * (w + 1)]
    out[r * w + x] = data[r * (w + 1) + 1 + x] + (type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0)
  }
  return out
}

const lastXref = (b: Uint8Array): number => {
  const m = [...Buffer.from(b.subarray(Math.max(0, b.length - 2048))).toString('latin1').matchAll(/startxref\s+(\d+)/g)].at(-1)
  if (!m) throw new Error('startxref yok')
  return Number(m[1])
}
function objectAt(b: Uint8Array, at: number, ctx: Ctx): { n: number; obj: PDFObject } {
  const head = /^\s*(\d+)\s+(\d+)\s+obj/.exec(Buffer.from(b.subarray(at, at + 40)).toString('latin1'))
  if (!head) throw new Error('Nesne yok')
  return { n: Number(head[1]), obj: PDFObjectParser.forBytes(b.subarray(at + head[0].length), ctx).parseObject() }
}

/**
 * `end` sonrasına eklenen bölümlerin, çapraz başvuru tablolarına göre değiştirdiği nesneler.
 * Yalnızca tabloda yazana bakılır; görüntüleyiciler de öyle yapar.
 */
function changes(pdf: Uint8Array, end: number, ctx: Ctx): { objects: Map<number, PDFObject>; roots: string[] } {
  const stop = lastXref(pdf.subarray(0, end))
  const objects = new Map<number, PDFObject>()
  const roots: string[] = []
  const seen = new Set<number>()
  const place = new Map<number, { at: number } | { stream: number; index: number }>()
  for (let pos = lastXref(pdf); pos !== stop;) {
    if (pos < end || seen.has(pos)) throw new Error('Beklenmeyen tablo')
    seen.add(pos)
    const add = (n: number, v: { at: number } | { stream: number; index: number }): void => { if (!place.has(n)) place.set(n, v) }
    let trailer: PDFDict
    const text = Buffer.from(pdf.subarray(pos)).toString('latin1')
    const table = /^\s*xref\s+/.exec(text)
    if (table) {
      let i = table[0].length
      for (let m; (m = /^(\d+)\s+(\d+)\s+/.exec(text.slice(i, i + 40)));) {
        i += m[0].length
        for (let k = 0; k < Number(m[2]); k++) {
          const e = /^(\d{10}) (\d{5}) ([nf])\s*/.exec(text.slice(i, i + 24))
          if (!e) throw new Error('Bozuk tablo')
          i += e[0].length
          if (e[3] === 'n') add(Number(m[1]) + k, { at: Number(e[1]) })
          else if (Number(m[1]) + k !== 0) throw new Error('Nesne silinmiş')
        }
      }
      if (!/^trailer/.test(text.slice(i, i + 7))) throw new Error('trailer yok')
      trailer = PDFObjectParser.forBytes(pdf.subarray(pos + i + 7), ctx).parseObject() as PDFDict
      if (trailer.has(N('XRefStm'))) throw new Error('Karma tablo')
    } else {
      const s = objectAt(pdf, pos, ctx).obj
      if (!(s instanceof PDFRawStream)) throw new Error('Tablo yok')
      trailer = s.dict
      const w = (trailer.get(N('W')) as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber())
      const idx = trailer.get(N('Index'))
      const index = idx instanceof PDFArray ? idx.asArray().map((x) => (x as PDFNumber).asNumber()) : [0, num(trailer, 'Size')!]
      const data = content(s)
      let i = 0
      const read = (len: number): number => { let v = 0; for (let k = 0; k < len; k++) v = v * 256 + data[i++]; return v }
      for (let r = 0; r < index.length; r += 2) for (let k = 0; k < index[r + 1]; k++) {
        if (i + w[0] + w[1] + w[2] > data.length) throw new Error('Eksik tablo')
        const type = w[0] ? read(w[0]) : 1
        const [a, b] = [read(w[1]), read(w[2])]
        const n = index[r] + k
        if (type === 1) add(n, { at: a })
        else if (type === 2) add(n, { stream: a, index: b })
        else if (n !== 0) throw new Error('Nesne silinmiş')
      }
    }
    if (trailer.has(N('Encrypt'))) throw new Error('Şifreleme eklenmiş')
    roots.push(String(trailer.get(N('Root'))))
    const prev = num(trailer, 'Prev')
    if (prev === undefined) throw new Error('Önceki tablo yok')
    pos = prev
  }
  const direct = (n: number): PDFObject => {
    const p = place.get(n)
    if (!p || !('at' in p) || p.at < end) throw new Error('Nesne imzalı bölümü gösteriyor')
    const o = objectAt(pdf, p.at, ctx)
    if (o.n !== n) throw new Error('Nesne numarası uyuşmuyor')
    return o.obj
  }
  for (const [n, p] of place) {
    if ('at' in p) { objects.set(n, direct(n)); continue }
    const s = direct(p.stream) as PDFRawStream
    const data = content(s)
    const first = num(s.dict, 'First')!
    const head = data.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number)
    if (head[p.index * 2] !== n) throw new Error('Nesne numarası uyuşmuyor')
    objects.set(n, PDFObjectParser.forBytes(new Uint8Array(data.subarray(first + head[p.index * 2 + 1])), ctx).parseObject())
  }
  return { objects, roots }
}

const same = (a: PDFObject | undefined, b: PDFObject | undefined): boolean => {
  if (a instanceof PDFRawStream && b instanceof PDFRawStream) return a.dict.toString() === b.dict.toString() && Buffer.from(a.contents).equals(Buffer.from(b.contents))
  return String(a) === String(b)
}

/** İmzadan sonra eklenenlerin belgeyi görünür biçimde değiştirip değiştirmediğini sınıflandırır. Emin olunamayan her durum 'other' sayılır. */
export async function laterChange(pdf: Uint8Array, end: number, whole: Doc): Promise<Later> {
  if (Buffer.from(pdf.subarray(end)).toString('latin1').trim() === '') return 'none'
  try {
    const old = await loadPdf(pdf.slice(0, end))
    const ctx = old.context
    const { objects, roots } = changes(pdf, end, whole.context)
    const rootRef = ctx.trailerInfo.Root as PDFRef
    if (roots.some((r) => r !== String(rootRef))) return 'other'
    const previous = new Map(ctx.enumerateIndirectObjects().map(([r, o]) => [r.objectNumber, o]))
    const now = new Map(whole.context.enumerateIndirectObjects().map(([r, o]) => [r.objectNumber, o]))
    // Dosyayı baştan sona tarayan bir okuyucu da tablodakiyle aynı içeriği görmeli.
    for (const [n, o] of previous) if (!same(now.get(n), objects.get(n) ?? o)) return 'other'
    for (const [n, o] of objects) if (!same(now.get(n), o) && !(o instanceof PDFRawStream && ['/XRef', '/ObjStm'].includes(String(o.dict.get(N('Type')))))) return 'other'

    const catalog = previous.get(rootRef.objectNumber) as PDFDict
    const refNumber = (o: PDFObject | undefined): number[] => o instanceof PDFRef ? [o.objectNumber] : []
    const children = (o: PDFObject | undefined, skip?: string): PDFObject[] => o instanceof PDFArray ? o.asArray()
      : o instanceof PDFDict ? o.entries().filter(([k]) => k !== N(skip ?? '')).map(([, v]) => v) : o instanceof PDFRawStream ? children(o.dict) : []
    // Doğrulama verisine ve belge bilgisine ait nesneler; başka yerde de kullanılıyorlarsa bu ayrıcalık verilmez.
    const aside = new Set([...refNumber(catalog.get(N('Metadata'))), ...refNumber(ctx.trailerInfo.Info)])
    const spread = (o: PDFObject | undefined): void => {
      if (o instanceof PDFRef) { if (aside.has(o.objectNumber)) return; aside.add(o.objectNumber); spread(previous.get(o.objectNumber)) } else children(o).forEach(spread)
    }
    spread(catalog.get(N('DSS')))
    const used = new Set<number>()
    const visit = (o: PDFObject | undefined, skip?: string): void => { for (const c of children(o, skip)) { if (c instanceof PDFRef) used.add(c.objectNumber); else visit(c) } }
    for (const [n, o] of previous) if (n === rootRef.objectNumber) { visit(new Map(catalog.entries()).size ? catalog : undefined, 'DSS') } else if (!aside.has(n)) visit(o)
    const metadata = refNumber(catalog.get(N('Metadata')))[0]
    const isAside = (n: number): boolean => aside.has(n) && (n === metadata || !used.has(n))

    let level: Later = 'validation'
    const get = (o: PDFObject | undefined, fresh: boolean): PDFObject | undefined =>
      o instanceof PDFRef ? (fresh ? objects.get(o.objectNumber) : undefined) ?? previous.get(o.objectNumber) ?? objects.get(o.objectNumber) : o
    const addedSignature = (o: PDFObject): boolean => {
      if (!(o instanceof PDFRef) || previous.has(o.objectNumber)) return false
      const w = objects.get(o.objectNumber)
      if (!(w instanceof PDFDict) || w.get(N('FT')) !== N('Sig') || w.has(N('Kids'))) return false
      const v = get(w.get(N('V')), true)
      if (!(v instanceof PDFDict) || !v.has(N('ByteRange'))) return false
      const r = get(w.get(N('Rect')), true)
      const box = r instanceof PDFArray ? r.asArray().map((x) => x instanceof PDFNumber ? x.asNumber() : NaN) : []
      const hidden = box.length === 4 && box[0] === box[2] && box[1] === box[3]
      if (!hidden || v.get(N('SubFilter')) !== N('ETSI.RFC3161')) level = 'signature'
      return true
    }
    const grown = (a: PDFObject | undefined, b: PDFObject | undefined): boolean => {
      const x = get(a, false); const y = get(b, true)
      if (!(y instanceof PDFArray) || (x && !(x instanceof PDFArray))) return false
      const before = x instanceof PDFArray ? x.asArray() : []
      const after = y.asArray()
      return before.every((v, i) => same(v, after[i])) && after.slice(before.length).every(addedSignature)
    }
    /** `special` dışındaki bütün anahtarlar aynı kalmalı. */
    const only = (a: PDFDict, b: PDFObject | undefined, special: Record<string, (x: PDFObject | undefined, y: PDFObject | undefined) => boolean>): boolean => {
      if (!(b instanceof PDFDict)) return false
      return [...new Set([...a.keys(), ...b.keys()])].every((k) => {
        const [x, y] = [a.get(k), b.get(k)]
        const f = special[k.toString().slice(1)]
        return same(x, y) || (f ? f(x, y) : false)
      })
    }
    const yes = (): boolean => true
    const form = (a: PDFObject | undefined, b: PDFObject | undefined): boolean => {
      const x = get(a, false); const y = get(b, true)
      if (x instanceof PDFDict) return only(x, y, { Fields: grown, SigFlags: yes })
      return y instanceof PDFDict && y.keys().every((k) => ['/Fields', '/SigFlags', '/DR', '/DA'].includes(k.toString())) && grown(undefined, y.get(N('Fields')))
    }
    const formRef = refNumber(catalog.get(N('AcroForm')))[0]
    const oldForm = get(catalog.get(N('AcroForm')), false)
    const lists = new Set(oldForm instanceof PDFDict ? refNumber(oldForm.get(N('Fields'))) : [])
    const pages = new Set(old.getPages().map((p) => { refNumber(p.node.get(N('Annots'))).forEach((n) => lists.add(n)); return p.ref.objectNumber }))

    for (const [n, o] of objects) {
      const was = previous.get(n)
      if (!was) { if (used.has(n)) return 'other'; continue }
      if (same(was, o)) continue
      let ok = false
      if (n === rootRef.objectNumber) ok = only(catalog, o, { DSS: yes, Extensions: yes, AcroForm: form, Metadata: (x) => !x })
      else if (isAside(n)) ok = true
      else if (n === formRef) ok = form(was, o)
      else if (lists.has(n)) ok = grown(was, o)
      else if (pages.has(n)) ok = only(was as PDFDict, o, { Annots: grown })
      else if (was instanceof PDFDict && was.get(N('FT')) === N('Sig') && !was.has(N('V'))) {
        ok = o instanceof PDFDict && o.has(N('V')) && only(was, o, { V: yes, AP: yes, M: yes, F: yes })
        level = 'signature'
      }
      if (!ok) return 'other'
    }
    return level
  } catch (e) {
    console.error('İmza sonrası ekleme çözülemedi:', (e as Error).message)
    return 'other'
  }
}
