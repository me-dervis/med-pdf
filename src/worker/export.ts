/** PDF'i başka biçimlere aktarır. */
import jpeg from 'jpeg-js'
import type { PdfDocument } from '../engine/pdf-document'
import type { Env } from './jobs'
import { using } from './jobs'
import { readPage, toSheets } from './flow'
import { eachImage, layout, png, takeBitmap, type Layout } from './layout'
import { csv, html, markdown, plainText, xml, postscript, pptx, rtf, tiff, xlsx } from './writers'

import { docx } from './word'

export interface OutFile { name: string; bytes: Uint8Array }
const jpg = (b: { width: number; height: number; data: Uint8Array }, q: number): Uint8Array => jpeg.encode({ width: b.width, height: b.height, data: b.data }, q).data

export function exportText(env: Env, bytes: Uint8Array, password: string, pages: number[], format: string, o: { title: string; comma: boolean }): Promise<Uint8Array> {
  return using(env.m, bytes, password, (d) => {
    if (format === 'docx') {
      const raw = pages.map((p, i) => { env.progress(`${p + 1}. sayfa okunuyor`, (90 * i) / pages.length); return readPage(d, p) })
      env.progress('Dosya yazılıyor', 92)
      return docx(toSheets(raw))
    }
    const list: Layout[] = pages.map((p, i) => { env.progress(`${p + 1}. sayfa okunuyor`, (90 * i) / pages.length); return layout(d, p, !['txt', 'xlsx', 'pptx', 'csv', 'md', 'xml'].includes(format)) })
    if (['txt', 'xlsx', 'csv', 'md', 'xml'].includes(format) && !list.some((l) => l.blocks.length)) throw new Error('Bu sayfalarda yazı yok. Belge taranmışsa önce “Yazıları tanı (OCR)” aracını kullan.')
    env.progress('Dosya yazılıyor', 92)
    if (format === 'xlsx') return xlsx(list, o.comma)
    if (format === 'html') return Buffer.from(html(list, o.title))
    if (format === 'rtf') return Buffer.from(rtf(list), 'latin1')
    if (format === 'txt') return Buffer.from('\ufeff' + plainText(list))
    if (format === 'csv') return Buffer.from('\ufeff' + csv(list, o.comma))
    if (format === 'md') return Buffer.from(markdown(list))
    if (format === 'xml') return Buffer.from(xml(list, o.title))
    if (format === 'pptx') return pptx(list.map((l, i) => ({ ...l, back: jpg(withoutText(d, pages[i]), 82) })))
    throw new Error('Bilinmeyen biçim.')
  })
}
/** Yazılar slaytta ayrı kutulara konur; arka planda bir daha görünmesinler diye çizimden çıkarılır. */
function withoutText(d: PdfDocument, page: number): { width: number; height: number; data: Uint8Array } {
  d.withPage(page, (p) => { for (let i = d.m.FPDFPage_CountObjects(p) - 1; i >= 0; i--) { const o = d.m.FPDFPage_GetObject(p, i); if (d.m.FPDFPageObj_GetType(o) === 1) { d.m.FPDFPage_RemoveObject(p, o); d.m.FPDFPageObj_Destroy(o) } } d.m.FPDFPage_GenerateContent(p) })
  return d.render(page, 2)
}

export function exportImages(env: Env, bytes: Uint8Array, password: string, pages: number[], format: string, dpi: number, base: string): Promise<OutFile[]> {
  return using(env.m, bytes, password, (d) => {
    const digits = String(d.pageCount).length
    const draw = (p: number, i: number): ReturnType<PdfDocument['render']> => { env.progress(`${p + 1}. sayfa`, (100 * i) / pages.length); return d.render(p, dpi / 72, true) }
    const name = (p: number, ext: string): string => `${base}-${String(p + 1).padStart(digits, '0')}.${ext}`
    if (format === 'tiff') return [{ name: `${base}.tif`, bytes: tiff(pages.map(draw), dpi) }]
    const sheet = (p: number, i: number): Parameters<typeof postscript>[0][number] => { const b = draw(p, i); const s = d.info().pages[p]; return { w: s.width, h: s.height, pw: b.width, ph: b.height, jpg: jpg(b, 90) } }
    if (format === 'ps') return [{ name: `${base}.ps`, bytes: Buffer.from(postscript(pages.map(sheet), false), 'latin1') }]
    return pages.map((p, i) => {
      if (format === 'eps') return { name: name(p, 'eps'), bytes: Buffer.from(postscript([sheet(p, i)], true), 'latin1') }
      const b = draw(p, i)
      return format === 'jpg' ? { name: name(p, 'jpg'), bytes: jpg(b, 90) } : { name: name(p, 'png'), bytes: png(b.width, b.height, b.data) }
    })
  })
}

/** Belgenin içindeki resimler. JPEG olanlar yeniden sıkıştırılmadan alınır. */
export function extractImages(env: Env, bytes: Uint8Array, password: string, base: string): Promise<OutFile[]> {
  return using(env.m, bytes, password, (d) => {
    const out: OutFile[] = []
    const had = new Set<string>()
    for (let i = 0; i < d.pageCount; i++) {
      env.progress(`${i + 1}. sayfa`, (100 * i) / d.pageCount)
      d.withPage(i, (page) => eachImage(d, page, (o) => {
        const n = d.m.FPDFImageObj_GetImageDataRaw(o, 0, 0)
        const raw = n > 0 ? d.withMem(n, (p) => { d.m.FPDFImageObj_GetImageDataRaw(o, p, n); return new Uint8Array(d.view().buffer.slice(p, p + n)) }) : new Uint8Array()
        const key = `${n}:${Buffer.from(raw.subarray(0, 4096)).toString('base64')}`
        if (n > 0 && had.has(key)) return
        had.add(key)
        const single = d.m.FPDFImageObj_GetImageFilterCount(o) === 1 && raw[0] === 0xff && raw[1] === 0xd8
        const b = single ? null : takeBitmap(d, d.m.FPDFImageObj_GetBitmap(o))
        if (b && (b.width < 4 || b.height < 4)) return
        const file = single ? { ext: 'jpg', bytes: raw } : b && { ext: 'png', bytes: png(b.width, b.height, b.data) }
        if (file) out.push({ name: `${base}-s${i + 1}-${out.length + 1}.${file.ext}`, bytes: file.bytes })
      }))
    }
    return out
  })
}
