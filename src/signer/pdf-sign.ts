import { createHash, randomBytes } from 'node:crypto'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFString } from '@cantoo/pdf-lib'
import type { Rect } from '../shared/types'
import { SignError } from './certificate'
import type { Evidence } from './revocation'
import { loadPdf } from './revisions'

export interface SignatureField { page: number; rect: Rect; image: Uint8Array; name: string; reason: string; certify?: number }
const N = (s: string): PDFName => PDFName.of(s)
const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

function pdfDate(d: Date): string {
  const o = -d.getTimezoneOffset()
  const z = Math.abs(o)
  return `D:${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${o < 0 ? '-' : '+'}${pad(Math.floor(z / 60))}'${pad(z % 60)}'`
}

/** Ekranda görünen (döndürülmüş, sol üst kökenli) dikdörtgeni sayfanın kendi koordinatlarına çevirir. */
export function toPageSpace(r: Rect, box: { x: number; y: number; width: number; height: number }, angle: number): [number, number, number, number] {
  const point = (dx: number, dy: number): [number, number] => {
    switch (angle) {
      case 90: return [box.x + dy, box.y + dx]
      case 180: return [box.x + box.width - dx, box.y + dy]
      case 270: return [box.x + box.width - dy, box.y + box.height - dx]
      default: return [box.x + dx, box.y + box.height - dy]
    }
  }
  const [x1, y1] = point(r.x, r.y)
  const [x2, y2] = point(r.x + r.w, r.y + r.h)
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
}

/** Özgün baytların sonuna imza alanı ekler, sonra kapsanan baytların özetini `makeCms` ile imzalatır. */
export async function signPdf(pdf: Uint8Array, f: SignatureField, cmsSize: number, makeCms: (digest: Buffer) => Promise<Buffer>): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, ignoreEncryption: true, preserveXFA: true })
  if (doc.isEncrypted) throw new SignError('Parolalı belgeler henüz imzalanamıyor. Belgenin parolasız bir kopyasını imzala.')
  const ctx = doc.context
  const old = ctx.largestObjectNumber
  const touched = new Set<PDFRef>()

  // Belgeyi onaylayan önceki bir imza her değişikliği yasaklamış olabilir (DocMDP, P=1).
  const docMdp = doc.catalog.lookupMaybe(N('Perms'), PDFDict)?.lookupMaybe(N('DocMDP'), PDFDict)
  const refs = docMdp?.lookupMaybe(N('Reference'), PDFArray)
  const level = refs && refs.size() ? refs.lookupMaybe(0, PDFDict)?.lookupMaybe(N('TransformParams'), PDFDict)?.lookupMaybe(N('P'), PDFNumber)?.asNumber() : undefined
  if (docMdp && level === 1) throw new SignError('Bu belge değişikliğe kapatılarak imzalanmış; yeni imza eklenemez.')
  const signed = (): boolean => ctx.enumerateIndirectObjects().some(([, o]) => o instanceof PDFDict && o.has(N('ByteRange')))
  if (f.certify && signed()) throw new SignError('Onay imzası belgedeki ilk imza olmalı. Bu belge daha önce imzalanmış.')

  const page = doc.getPage(f.page)
  const angle = ((page.getRotation().angle % 360) + 360) % 360
  const rect = toPageSpace(f.rect, page.getCropBox(), angle)
  const image = await doc.embedPng(f.image)
  await image.embed()

  const { w, h } = f.rect
  const cos = Math.round(Math.cos((angle * Math.PI) / 180))
  const sin = Math.round(Math.sin((angle * Math.PI) / 180))
  const appearance = ctx.register(ctx.stream(`q ${w} 0 0 ${h} 0 0 cm /Im Do Q`, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Matrix: [cos, sin, -sin, cos, 0, 0], Resources: { XObject: { Im: image.ref } }
  }))
  const HOLE = 9999999999
  const sig = ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'ETSI.CAdES.detached', ByteRange: [0, HOLE, HOLE, HOLE],
    Contents: PDFHexString.of('0'.repeat(cmsSize * 2)), M: PDFString.of(pdfDate(new Date())), Name: PDFHexString.fromText(f.name)
  }) as PDFDict
  if (f.reason) sig.set(N('Reason'), PDFHexString.fromText(f.reason))
  if (f.certify) sig.set(N('Reference'), ctx.obj([{ Type: 'SigRef', TransformMethod: 'DocMDP', TransformParams: { Type: 'TransformParams', P: f.certify, V: PDFName.of('1.2') } }]))
  const sigRef = ctx.register(sig)
  const widget = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of(`Imza-${randomBytes(4).toString('hex')}`), V: sigRef, F: 132,
    Rect: rect, P: page.ref, MK: { R: angle }, AP: { N: appearance }
  }))

  /** Dizi ayrı bir nesneyse onu, değilse içinde durduğu sözlüğü değişmiş sayar. */
  const append = (owner: PDFDict, ownerRef: PDFRef, key: string): void => {
    const raw = owner.get(N(key))
    const list = ctx.lookup(raw)
    if (list instanceof PDFArray) { list.push(widget); touched.add(raw instanceof PDFRef ? raw : ownerRef) }
    else { owner.set(N(key), ctx.obj([widget])); touched.add(ownerRef) }
  }
  append(page.node, page.ref, 'Annots')
  const rootRef = ctx.trailerInfo.Root as PDFRef
  const rawForm = doc.catalog.get(N('AcroForm'))
  let form = ctx.lookup(rawForm)
  if (!(form instanceof PDFDict)) { form = ctx.obj({ Fields: [] }) as PDFDict; doc.catalog.set(N('AcroForm'), form) }
  const formRef = rawForm instanceof PDFRef && ctx.lookup(rawForm) === form ? rawForm : rootRef
  append(form as PDFDict, formRef, 'Fields');
  (form as PDFDict).set(N('SigFlags'), PDFNumber.of(3))
  touched.add(formRef)
  if (f.certify) {
    const perms = doc.catalog.lookupMaybe(N('Perms'), PDFDict)
    const next = ctx.obj({}) as PDFDict
    for (const [k, v] of perms?.entries() ?? []) next.set(k, v)
    next.set(N('DocMDP'), sigRef)
    doc.catalog.set(N('Perms'), next)
    touched.add(rootRef)
  }

  const out = appendObjects(pdf, ctx, old, touched)
  return fill(out, pdf.length, cmsSize, makeCms)
}

/** Sertifikaları ve iptal bilgisini belgeye ekler (PAdES B-LT); kurum adresleri kapansa da imza doğrulanabilir. */
export async function addValidationData(pdf: Uint8Array, ev: Evidence): Promise<Uint8Array> {
  const doc = await loadPdf(pdf)
  const ctx = doc.context
  const old = ctx.largestObjectNumber
  const now = doc.catalog.lookup(N('DSS'))
  const dss = ctx.obj({ Type: 'DSS' }) as PDFDict
  if (now instanceof PDFDict) for (const [k, v] of now.entries()) dss.set(k, v)
  for (const [key, list] of [['Certs', ev.certs], ['OCSPs', ev.ocsps], ['CRLs', ev.crls]] as const) {
    if (!list.length) continue
    const had = dss.lookup(N(key))
    dss.set(N(key), ctx.obj([...(had instanceof PDFArray ? had.asArray() : []), ...list.map((b) => ctx.register(ctx.flateStream(b)))]))
  }
  doc.catalog.set(N('DSS'), ctx.register(dss))
  return appendObjects(pdf, ctx, old, new Set([ctx.trailerInfo.Root as PDFRef]))
}

/** Yeni ve değişen nesneleri, önceki tabloyla aynı türde bir çapraz başvuru tablosuyla sona yazar. */
function appendObjects(pdf: Uint8Array, ctx: PDFDocument['context'], old: number, touched: Set<PDFRef>): Buffer {
  const base = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.length)
  const prev = Number(/startxref\s+(\d+)\s*(?:%%EOF)?\s*$/.exec(base.subarray(-2048).toString('latin1').replace(/%%EOF[\s\0]*$/, ''))?.[1] ?? NaN)
  const at = base.subarray(prev, prev + 32).toString('latin1')
  const table = /^\s*xref/.test(at)
  if (!Number.isInteger(prev) || (!table && !/^\s*\d+\s+\d+\s+obj/.test(at))) throw new SignError('REBUILD')

  const parts: Buffer[] = [base]
  let size = base.length
  const write = (b: Buffer | string): void => { const x = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(x); size += x.length }
  const bytes = (o: PDFObject): Buffer => { const b = Buffer.alloc(o.sizeInBytes()); o.copyBytesInto(b, 0); return b }
  if (base.at(-1) !== 10) write('\n')
  const entries: { n: number; g: number; at: number }[] = []
  const changed = ctx.enumerateIndirectObjects().filter(([r]) => r.objectNumber > old || touched.has(r))
  for (const [ref, obj] of changed.sort((a, b) => a[0].objectNumber - b[0].objectNumber)) {
    entries.push({ n: ref.objectNumber, g: ref.generationNumber, at: size })
    write(`${ref.objectNumber} ${ref.generationNumber} obj\n`); write(bytes(obj)); write('\nendobj\n')
  }

  const start = size
  const info = ctx.trailerInfo
  const next = Math.max(ctx.largestObjectNumber, old) + 1
  const first = ctx.lookup(info.ID) instanceof PDFArray ? (ctx.lookup(info.ID) as PDFArray).get(0) : PDFHexString.of(randomBytes(16).toString('hex'))
  const trailer = ctx.obj({ Size: table ? next : next + 1, Root: info.Root, Prev: prev, ID: [first, PDFHexString.of(randomBytes(16).toString('hex'))] }) as PDFDict
  if (info.Info) trailer.set(N('Info'), info.Info)
  if (!table) entries.push({ n: next, g: 0, at: start })
  const runs: (typeof entries)[] = []
  for (const e of entries) { const r = runs.at(-1); if (r && r.at(-1)!.n + 1 === e.n) r.push(e); else runs.push([e]) }
  if (table) {
    write('xref\n')
    for (const r of runs) write(`${r[0].n} ${r.length}\n${r.map((e) => `${pad(e.at, 10)} ${pad(e.g, 5)} n\r\n`).join('')}`)
    write('trailer\n'); write(bytes(trailer))
  } else {
    const body = Buffer.concat(entries.map((e) => { const b = Buffer.alloc(8); b[0] = 1; b.writeUIntBE(e.at, 1, 5); b.writeUInt16BE(e.g, 6); return b }))
    trailer.set(N('Type'), N('XRef'))
    trailer.set(N('W'), ctx.obj([1, 5, 2]))
    trailer.set(N('Index'), ctx.obj(runs.flatMap((r) => [r[0].n, r.length])))
    trailer.set(N('Length'), PDFNumber.of(body.length))
    write(`${next} 0 obj\n`); write(bytes(PDFRawStream.of(trailer, body))); write('\nendobj')
  }
  write(`\nstartxref\n${start}\n%%EOF\n`)
  return Buffer.concat(parts, size)
}

async function fill(out: Buffer, from: number, cmsSize: number, makeCms: (digest: Buffer) => Promise<Buffer>): Promise<Uint8Array> {
  const open = out.indexOf(`<${'0'.repeat(cmsSize * 2)}>`, from, 'latin1')
  const hole = '9999999999 9999999999 9999999999'
  const range = out.indexOf(hole, from, 'latin1')
  if (open < 0 || range < 0) throw new Error('İmza alanı yazılamadı')
  const close = open + cmsSize * 2 + 2
  out.write(`${open} ${close} ${out.length - close}`.padEnd(hole.length), range, 'latin1')
  const digest = createHash('sha256').update(out.subarray(0, open)).update(out.subarray(close)).digest()
  const cms = await makeCms(digest)
  if (cms.length > cmsSize) throw new Error('İmza ayrılan alana sığmadı')
  out.write(cms.toString('hex'), open + 1, 'latin1')
  return out
}
