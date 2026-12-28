import { readFile } from 'node:fs/promises'
import { PDFDocument, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from '@cantoo/pdf-lib'
import { expect, test } from 'vitest'
import { answers, dir, file, launch, openDoc, page, tool, values } from './harness'

type Alan = { index: number; name: string; value: string; checked: boolean }
const api = <T,>(m: string, ...a: unknown[]): Promise<T> => page.evaluate(([m, a]) => (window as never as { medpdf: Record<string, (...x: unknown[]) => Promise<never>> }).medpdf[m as string](...a as unknown[]), [m, a] as const) as Promise<T>
const fields = async (id: string): Promise<Alan[]> => (await api<{ fields: Alan[] }>('marks', id, 0)).fields
const saved = async (id: string, name: string): Promise<Buffer> => { await answers({ save: `${dir}/${name}`, box: 0 }); await api('save', id, true); return readFile(`${dir}/${name}`) }
/** Dosyadaki bütün yazı değerleri ve açılmış akışlar. */
async function inside(b: Uint8Array): Promise<string> {
  const d = await PDFDocument.load(b, { updateMetadata: false }), out: string[] = []
  const walk = (o: unknown): void => {
    if (o instanceof PDFString || o instanceof PDFHexString) out.push(o.decodeText())
    else if (o instanceof PDFDict) o.entries().forEach(([k, v]) => { out.push(k.decodeText()); walk(v) })
    else if (o instanceof PDFRawStream) { walk(o.dict); try { out.push(Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')) } catch { out.push(Buffer.from(o.contents).toString('latin1')) } }
    else if (o && typeof o === 'object' && 'asArray' in o) (o as { asArray(): unknown[] }).asArray().forEach(walk)
  }
  d.context.enumerateIndirectObjects().forEach(([, o]) => walk(o))
  walk(d.context.trailerInfo.Info instanceof PDFRef ? undefined : d.context.trailerInfo.Info)
  return out.join('\n')
}
const T = PDFHexString.fromText
async function secret(): Promise<Uint8Array> {
  const d = await PDFDocument.create(), c = d.context, p = d.addPage([595, 842])
  d.setTitle('Dosya 12345678901')
  p.drawText('No 12345678901 kalan', { x: 60, y: 742 })
  const f = d.getForm().createTextField('ad'); f.setText('GIZLIDEGER'); f.addToPage(p, { x: 60, y: 600, width: 160, height: 20 })
  const js = c.register(c.obj({ S: 'JavaScript', JS: T('GIZLIKOD') }))
  const uri = c.obj({ S: 'URI', URI: PDFString.of('https://ornek.test'), Next: [js] })
  p.node.addAnnot(c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: [300, 600, 340, 620], A: uri })))
  p.node.set(PDFName.of('AF'), c.obj([c.register(c.obj({ Type: 'Filespec', F: T('GIZLIEK.txt'), EF: { F: c.register(c.stream('GIZLIICERIK')) } }))]))
  const root = c.nextRef(); const mark = c.register(c.obj({ Title: T('Bölüm 12345678901'), Parent: root, Dest: [p.ref, 'Fit'] }))
  c.assign(root, c.obj({ Type: 'Outlines', First: mark, Last: mark, Count: 1 })); d.catalog.set(PDFName.of('Outlines'), root)
  d.catalog.set(PDFName.of('StructTreeRoot'), c.register(c.obj({ Type: 'StructTreeRoot', K: c.register(c.obj({ S: 'P', P: root, ActualText: T('12345678901'), Alt: T('no 12345678901') })) })))
  return d.save({ useObjectStreams: false })
}

test('karartılan bilginin gizli kopyaları ve bütün betikler dosyadan çıkar', async () => {
  await launch(); await answers({ box: 0 })
  const pdf = await file('g.pdf', await secret())
  let id = await openDoc(pdf)
  expect(await inside(await secret())).toMatch(/GIZLIDEGER[^]*GIZLIKOD|GIZLIKOD[^]*GIZLIDEGER/)
  expect((await tool('redactRect', id, {}, { x: 100, y: 225, w: 40, h: 10 }))!.message).toBe('Alan kalıcı olarak karartıldı')
  expect(await inside(await saved(id, 'alan.pdf'))).not.toContain('GIZLIDEGER')
  id = await openDoc(await file('g2.pdf', await secret()))
  expect((await tool('redactText', id, values('redactText', { words: '12345678901\ngizlideger' })))!.message).toBe('1 yer karartıldı; başlık, yer imi gibi gizli yerlerden de silindi. Form alanı, not ya da ek gibi bir yerde de geçiyor; orada dosyada kaldı')
  expect(await inside(await saved(id, 'yazi.pdf'))).not.toContain('12345678901')
  id = await openDoc(await file('g3.pdf', await secret()))
  await tool('sanitize', id, values('sanitize'))
  expect(await inside(await saved(id, 'temiz.pdf'))).not.toMatch(/GIZLI(KOD|EK|ICERIK)/)
  expect((await tool('scripts', id))!.report!.title).toBe('JavaScript yok')
})

test('tek seçimli düğmenin Türkçe değeri görünür ve dosyadan geri gelir; ileti yazılanı sayar', async () => {
  await launch(); await answers({ box: 0 })
  const id = await openDoc(await file('r.pdf', await (async () => { const d = await PDFDocument.create(); d.addPage([595, 842]); return d.save() })()))
  for (const [i, choice] of ['evet', 'hayır', 'şüpheli'].entries()) await tool('addField', id, values('addField', { kind: 'radio', name: 's', choice }), { x: 60 + 30 * i, y: 100, w: 16, h: 16 })
  await tool('addField', id, values('addField', { kind: 'combo', name: 'il', options: 'Muş\nVan' }), { x: 60, y: 140, w: 100, h: 20 })
  const mark = async (n: number): Promise<void> => { await api('edit', id, { type: 'field', page: 0, index: (await fields(id))[n].index, value: true }) }
  await expect(tool('addField', id, values('addField', { kind: 'radio', name: 's', choice: 'hayır' }), { x: 200, y: 100, w: 16, h: 16 })).rejects.toThrow('zaten bu değeri')
  await mark(1)
  expect((await fields(id)).slice(0, 3).map((f) => `${f.checked} ${f.value}`)).toEqual(['false hayır', 'true hayır', 'false hayır'])
  for (const format of ['json', 'csv', 'xfdf', 'fdf']) {
    await answers({ save: `${dir}/v.${format}`, box: 0 }); await tool('exportForm', id, values('exportForm', { format }))
    await mark(0)
    expect((await tool('importForm', id, values('importForm', { files: [`${dir}/v.${format}`] })))!.message).toBe('Dosyadaki 2 değerden 2 tanesi forma yazıldı')
    expect((await fields(id)).slice(0, 3).map((f) => f.checked)).toEqual([false, true, false])
  }
  expect(await readFile(`${dir}/v.json`, 'utf8')).toContain('"s": "hayır"')
  const own = await file('w.json', Buffer.from(JSON.stringify({ s: 'olmayan', il: 'Van', yok: 'x' })))
  expect((await tool('importForm', id, values('importForm', { files: [own] })))!.message).toBe('Dosyadaki 3 değerden 1 tanesi forma yazıldı')
})

test('parola sınırı ve kısıtlı belgede yetki', async () => {
  await launch(); await answers({ box: 0 })
  const id = await openDoc(await file('p.pdf', await secret()))
  await expect(tool('protect', id, values('protect', { user: 'ş'.repeat(64), owner: 'y' }))).rejects.toThrow('En çok 127')
  await tool('protect', id, values('protect', { user: 'ş'.repeat(63), owner: 'yetki' }))
  await expect(tool('protect', id, values('protect', { user: '', owner: 'baska', change: true }))).rejects.toThrow('yetki vermiyor')
  // Parolalı belgede sayfa kararır, kalan kopya söylenir.
  expect((await tool('redactText', id, values('redactText', { words: '12345678901' })))!.message).toMatch(/^1 yer karartıldı\. Belge parolalı/)
  expect((await tool('unprotect', id, values('unprotect', { owner: 'yetki' })))!.state!.info.encrypted).toBe(false)
  await tool('protect', id, values('protect', { user: '', owner: 'yeni' }))
  await tool('protect', id, values('protect', { user: '', owner: 'yeni2' }))
})
