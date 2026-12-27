import { crc32, deflateSync } from 'node:zlib'
import { PDFDocument, StandardFonts, degrees, PDFName, PDFString, PDFHexString } from '@cantoo/pdf-lib'

export async function makePdf(opts: { pages?: string[]; attachments?: Record<string, string>; password?: string; compress?: boolean; rotate?: number; pageAttachment?: boolean } = {}): Promise<Uint8Array> {
  const d = await PDFDocument.create()
  d.setTitle('Deneme belgesi')
  const font = await d.embedFont(StandardFonts.Helvetica)
  for (const t of opts.pages ?? ['Birinci sayfa', 'Ikinci sayfa', 'Ucuncu sayfa']) {
    const p = d.addPage([595, 842])
    p.drawText(t, { x: 72, y: 740, size: 24, font })
    if (opts.rotate) p.setRotation(degrees(opts.rotate))
  }
  for (const [name, body] of Object.entries(opts.attachments ?? {}))
    await d.attach(new TextEncoder().encode(body), name, { mimeType: 'text/plain' })
  if (opts.pageAttachment) {
    const ef = d.context.register(d.context.stream('sayfa eki'))
    const spec = d.context.register(d.context.obj({
      Type: 'Filespec', F: PDFString.of('not.txt'), UF: PDFHexString.fromText('not.txt'), EF: { F: ef }
    }))
    d.getPage(0).node.set(PDFName.of('Annots'), d.context.obj([
      d.context.register(d.context.obj({ Type: 'Annot', Subtype: 'FileAttachment', Rect: [10, 10, 30, 30], FS: spec }))
    ]))
  }
  if (opts.password) await d.encrypt({ userPassword: opts.password, ownerPassword: opts.password })
  return d.save({ useObjectStreams: opts.compress ?? false })
}

/** 20x7 deneme görüntüsü: sol yarı kırmızı, sağ yarı mavi. */
export const PNG = ((): Uint8Array => {
  const raw = Buffer.concat(Array.from({ length: 7 }, () => Buffer.from([0, ...Array.from({ length: 20 }, (_, x) => x < 10 ? [255, 0, 0] : [0, 0, 255]).flat()])))
  const chunk = (t: string, d: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(t), d]); const n = Buffer.alloc(4); n.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(body)); return Buffer.concat([n, body, c])
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(20, 0); head.writeUInt32BE(7, 4); head[8] = 8; head[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
})()
/** Üç katmanlı çizim: Duvarlar açık, Ölçüler kapalı, Pafta kilitli. Kırmızı kareler 40 ve 140 noktasında başlar. */
export async function layered(): Promise<Uint8Array> {
  const p = await PDFDocument.create()
  const c = p.context
  const page = p.addPage([300, 300])
  const [a, b, l] = ['Duvarlar', 'Ölçüler', 'Pafta'].map((n) => c.register(c.obj({ Type: 'OCG', Name: PDFHexString.fromText(n) })))
  p.catalog.set(PDFName.of('OCProperties'), c.obj({ OCGs: [a, b, l], D: { Order: [a, b, l], OFF: [b], Locked: [l], AS: [{ Event: 'View', Category: ['View'], OCGs: [a, b] }] } }))
  page.node.set(PDFName.of('Resources'), c.obj({ Properties: { A: a, B: b } }))
  page.node.set(PDFName.of('Contents'), c.register(c.stream('/OC /A BDC 1 0 0 rg 40 220 40 40 re f EMC /OC /B BDC 1 0 0 rg 140 220 40 40 re f EMC')))
  return p.save()
}
/** Taranmış belge: her sayfa tek bir görüntü akışıdır. Büyük belge hızlı üretilsin diye dosya elle yazılır. */
export function scanPdf(pages: number, image: (page: number) => Uint8Array, size = { w: 1240, h: 1754 }, filter = 'DCTDecode'): Uint8Array {
  const parts: Uint8Array[] = []
  const at: number[] = []
  let pos = 0
  const push = (b: Uint8Array | string): void => { const v = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(v); pos += v.length }
  const obj = (body: string, stream?: Uint8Array): void => { at.push(pos); push(`${at.length} 0 obj\n${body}`); if (stream) { push('\nstream\n'); push(stream); push('\nendstream') } push('\nendobj\n') }
  push('%PDF-1.5\n%\xe2\xe3\xcf\xd3\n')
  obj('<</Type/Catalog/Pages 2 0 R>>')
  obj(`<</Type/Pages/Count ${pages}/Kids[${Array.from({ length: pages }, (_, i) => `${3 + i * 3} 0 R`).join(' ')}]>>`)
  const draw = Buffer.from('q 595 0 0 842 0 0 cm /I Do Q')
  for (let i = 0; i < pages; i++) {
    const data = image(i)
    obj(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${4 + i * 3} 0 R/Resources<</XObject<</I ${5 + i * 3} 0 R>>>>>>`)
    obj(`<</Length ${draw.length}>>`, draw)
    obj(`<</Type/XObject/Subtype/Image/Width ${size.w}/Height ${size.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/${filter}/Length ${data.length}>>`, data)
  }
  const xref = pos
  push(`xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${at.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(parts)
}
