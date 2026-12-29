import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WrappedPdfiumModule } from '@embedpdf/pdfium'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import type { SignatureReport } from '../src/shared/types'
import { certInfo, readCertificate } from '../src/signer/certificate'
import { buildCms } from '../src/signer/cms'
import { openP12 } from '../src/signer/p12'
import { signPdf } from '../src/signer/pdf-sign'
import { noEvidence } from '../src/signer/revocation'
import { pdfTime, trustAlso, useRoots, verifyAll, verifySignature } from '../src/signer/verify'
import { makePdf, PNG } from './fixtures'

const D = 'tests/sahte-sertifika'
const key = (n: string, pw = 'sahte') => openP12(readFileSync(`${D}/${n}.p12`), pw)
let m: WrappedPdfiumModule
let tmp: string
let tsa: Server
let tsaUrl: string
beforeAll(async () => {
  m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
  tmp = mkdtempSync(join(tmpdir(), 'medpdf-test-'))
  writeFileSync(join(tmp, 'tsa.cnf'), `[tsa]\ndefault_tsa=t\n[t]\nserial=${join(tmp, 'serial').replaceAll('\\', '/')}\nsigner_digest=sha256\ndefault_policy=1.2.3.4\ndigests=sha256\nordering=no\ntsa_name=no\ness_cert_id_alg=sha256\n`)
  writeFileSync(join(tmp, 'serial'), '01')
  tsa = createServer(async (q, r) => {
    const parts: Buffer[] = []
    for await (const c of q) parts.push(c as Buffer)
    writeFileSync(join(tmp, 'q.tsq'), Buffer.concat(parts))
    execFileSync('openssl', ['ts', '-reply', '-config', join(tmp, 'tsa.cnf'), '-queryfile', join(tmp, 'q.tsq'), '-signer', `${D}/tsa.pem`, '-inkey', `${D}/tsa.key`, '-out', join(tmp, 'r.tsr')], { stdio: 'pipe' })
    r.writeHead(200, { 'content-type': 'application/timestamp-reply' }).end(readFileSync(join(tmp, 'r.tsr')))
  }).listen(0, '127.0.0.1')
  await new Promise((r) => tsa.once('listening', r))
  tsaUrl = `http://127.0.0.1:${(tsa.address() as AddressInfo).port}/`
})
afterAll(() => { tsa.close(); rmSync(tmp, { recursive: true, force: true }) })

const sign = (pdf: Uint8Array, k = key('rsa'), url = '', page = 0): Promise<Uint8Array> =>
  signPdf(pdf, { page, rect: { x: 60, y: 600, w: 200, h: 70 }, image: PNG, name: certInfo(k.cert).name, reason: 'Onaylıyorum' }, url ? 24576 : 12288, (d) => buildCms(d, k, url))
const reports = async (pdf: Uint8Array): Promise<SignatureReport[]> => {
  const d = PdfDocument.open(m, pdf)
  const raw = d.signatures()
  d.close()
  return (await verifyAll(pdf, raw, 'offline', noEvidence())).reports
}
const keep = (n: string, b: Uint8Array): void => { if (process.env.IMZA_CIKTI) writeFileSync(join(process.env.IMZA_CIKTI, n), b) }

test.each([['rsa', false], ['rsa', true], ['ec', false], ['ec', true], ['rsa-eski-bicim', false]])('%s ile imzalar (sıkıştırılmış: %s)', async (n, compress) => {
  const src = await makePdf({ compress })
  const out = await sign(src, key(n))
  keep(`${n}-${compress}.pdf`, out)
  expect(Buffer.from(out.subarray(0, src.length)).equals(Buffer.from(src))).toBe(true)
  const [r, ...rest] = await reports(out)
  expect(rest).toEqual([])
  expect(r).toMatchObject({ state: 'ok', name: n === 'ec' ? 'Çağrı Öz' : 'Ayşe Işık', issuer: 'Sahte Test Köku', reason: 'Onaylıyorum', later: 'none', certInDate: true, trusted: false, timeSource: 'signer' })
  expect(Math.abs(r.time! - Date.now())).toBeLessThan(10_000)
})

test('zaman damgası eklenir ve denetlenir', async () => {
  const out = await sign(await makePdf(), key('rsa'), tsaUrl)
  keep('damgali.pdf', out)
  expect((await reports(out))[0]).toMatchObject({ state: 'ok', timeSource: 'unknown-tsa' })
  await expect(sign(await makePdf(), key('rsa'), 'http://127.0.0.1:9/')).rejects.toThrow('ulaşılamadı')
})

test('ikinci imza ilkini bozmaz', async () => {
  const one = await sign(await makePdf({ compress: true }))
  const two = await sign(one, key('ec'), '', 1)
  keep('iki.pdf', two)
  expect((await reports(two)).map((r) => [r.name, r.state, r.later])).toEqual([['Ayşe Işık', 'ok', 'signature'], ['Çağrı Öz', 'ok', 'none']])
})

test('oynanmış belge yakalanır', async () => {
  const out = await sign(await makePdf())
  const at = Buffer.from(out).indexOf('/MediaBox')
  const changed = out.slice()
  changed[Buffer.from(out).indexOf('595', at)] = 0x36
  expect((await reports(changed))[0]).toMatchObject({ state: 'broken', detail: 'Belge imzalandıktan sonra değiştirilmiş.' })
  // imza değerinin kendisi
  const d = PdfDocument.open(m, out); const raw = d.signatures()[0]; d.close()
  const cms = Buffer.from(raw.contents); const end = cms.findLastIndex((b) => b !== 0); cms[end - 20] ^= 1
  const forged = Buffer.from(out); forged.write(cms.toString('hex'), raw.byteRange[1] + 1, 'latin1')
  expect((await reports(forged))[0].state).toBe('broken')
  // kapsanmayan alana içerik saklama
  expect(verifySignature(out, { ...raw, byteRange: [0, raw.byteRange[1] - 40, raw.byteRange[2], raw.byteRange[3]] }).state).toBe('broken')
})

test('imzadan sonra düzenleme görünür olur', async () => {
  const d = PdfDocument.open(m, await sign(await makePdf()))
  d.edit({ type: 'rotate', pages: [1], by: 90 })
  expect((await reports(d.save(true)))[0]).toMatchObject({ state: 'ok', later: 'other' })
  d.close()
})

/** Dosyanın sonuna, imzalı bölüme dokunmadan yeni nesneler ekler. */
const append = (pdf: Uint8Array, objects: [number, string][]): Uint8Array => {
  const text = Buffer.from(pdf).toString('latin1'), root = /\/Root (\d+ 0 R)/.exec(text.slice(text.lastIndexOf('trailer')))![1]
  let out = text + '\n', table = 'xref\n'
  for (const [n, body] of objects) { table += `${n} 1\n${String(out.length).padStart(10, '0')} 00000 n\r\n`; out += `${n} 0 obj\n${body}\nendobj\n` }
  const at = out.length
  return Buffer.from(`${out}${table}trailer\n<</Size ${Math.max(...objects.map((o) => o[0])) + 1}/Root ${root}/Prev ${/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)![1]}>>\nstartxref\n${at}\n%%EOF\n`, 'latin1')
}
test.runIf(process.env.MEDPDF_SINAMA)('imza süsü verilmiş görüntü, imzalı belgeyi değiştirilmiş gösterir', async () => {
  const signed = await sign(await makePdf()), text = Buffer.from(signed).toString('latin1')
  const objects = [...text.matchAll(/(?:^|\n)(\d+) 0 obj\s([\s\S]*?)\sendobj/g)].map((x) => [Number(x[1]), x[2]] as [number, string])
  const [page, body] = objects.findLast((o) => /\/Type\s*\/Page\b(?!s)/.test(o[1]) && o[1].includes('/Annots'))!
  const [form, fields] = objects.findLast((o) => o[1].includes('/Fields'))!, value = objects.findLast((o) => o[1].includes('/ByteRange'))![0]
  const n = Math.max(...objects.map((o) => o[0])) + 1
  const add = (s: string, k: string): string => { const r = s.replace(new RegExp(`/${k}\\s*\\[([^\\]]*)\\]`), `/${k}[$1 ${n} 0 R]`); expect(r).not.toBe(s); return r }
  const look: [number, string] = [n + 2, '<</Type/XObject/Subtype/Form/BBox[0 0 400 200]/Length 26>>\nstream\n1 1 1 rg 0 0 400 200 re f \nendstream']
  const box = (sub: string, v: string, rect = '0 450 400 650'): [number, string] => [n, `<</Type/Annot/Subtype/${sub}/FT/Sig/T(x)/V ${v}/F 4/Rect[${rect}]/AP<</N ${n + 2} 0 R>>>>`]
  const empty: [number, string] = [n + 1, '<</Type/Sig/ByteRange[0 0 0 0]>>'], forged: [number, string] = [n + 1, `<</Type/Sig/SubFilter/ETSI.CAdES.detached/ByteRange[0 ${text.length} ${text.length + 9} 0]/Contents<30>>>`]
  const shown: [number, string] = [page, add(body, 'Annots')], listed: [number, string] = [form, add(fields, 'Fields')]
  for (const extra of [[box('Stamp', `${n + 1} 0 R`), empty], [box('Widget', `${n + 1} 0 R`), empty], [box('Widget', `${n + 1} 0 R`, '0 0 0 0'), [n + 1, '<</Type/Sig/SubFilter/ETSI.RFC3161/ByteRange[0 0 0 0]>>']],
    // Belgedeki gerçek imzayı gösteren ikinci kutu; formda sayılsa da yeni bir imza değildir.
    [listed, box('Widget', `${value} 0 R`)], [listed, box('Widget', `${n + 1} 0 R`), empty], [box('Widget', `${n + 1} 0 R`), forged]] as [number, string][][]) {
    const r = await reports(append(signed, [shown, look, ...extra]))
    expect(r[0]).toMatchObject({ state: 'ok', later: 'other' })
  }
  // Listelenen sahte imza kendi satırında bozuk görünür.
  expect((await reports(append(signed, [shown, look, listed, box('Widget', `${n + 1} 0 R`), forged]))).map((r) => r.state)).toContain('broken')
})
test.runIf(process.env.MEDPDF_SINAMA)('imzalanmamış imza kutusu imza sayılmaz', async () => {
  const src = await makePdf(), text = Buffer.from(src).toString('latin1')
  const root = /\/Root (\d+) 0 R/.exec(text)![1], body = new RegExp(`(?:^|\\n)${root} 0 obj\\s([\\s\\S]*?)\\sendobj`).exec(text)![1], n = [...text.matchAll(/\n(\d+) 0 obj/g)].reduce((a, x) => Math.max(a, Number(x[1])), 0) + 1
  const boxed = append(src, [[Number(root), body.replace(/>>\s*$/, `/AcroForm<</Fields[${n} 0 R]>>>>`)], [n, '<</Type/Annot/Subtype/Widget/FT/Sig/T(imza)/F 4/Rect[50 50 200 100]>>']])
  expect(await reports(boxed)).toEqual([])
  expect(await reports(await sign(boxed))).toMatchObject([{ state: 'ok', later: 'none', weak: false }])
})

test.each([0, 90, 180, 270])('imza %i derece döndürülmüş sayfada doğru yerde ve düz', async (rotate) => {
  const area = (pdf: Uint8Array): number[] => {
    const d = PdfDocument.open(m, pdf)
    const b = d.render(0, 1)
    d.close()
    // Deneme görüntüsünün sol yarısı kırmızı, sağ yarısı mavi.
    const box = (test: (i: number) => boolean): number[] => {
      let [x1, y1, x2, y2] = [1e9, 1e9, -1, -1]
      for (let i = 0; i < b.data.length; i += 4) if (test(i)) { const p = i / 4; const x = p % b.width; const y = Math.floor(p / b.width); x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y) }
      return [x1, y1, x2, y2]
    }
    return [...box((i) => b.data[i] > 200 && b.data[i + 2] < 60), ...box((i) => b.data[i + 2] > 200 && b.data[i] < 60)]
  }
  const near = (got: number[], want: number[]): void => got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} / ${want}`).toBeLessThanOrEqual(3))
  const rect = { x: 60, y: 400, w: 200, h: 70 }
  const want = [60, 400, 160, 470, 160, 400, 260, 470]
  const src = await makePdf({ rotate })
  const k = key('rsa')
  near(area(await signPdf(src, { page: 0, rect, image: PNG, name: 'x', reason: '' }, 12288, (d) => buildCms(d, k, ''))), want)
  const d = PdfDocument.open(m, src)
  d.edit({ type: 'stamp', page: 0, rect, image: PNG })
  near(area(d.save(false)), want)
  d.close()
})

test('hatalı girişler anlaşılır biçimde reddedilir', async () => {
  expect(() => key('rsa', 'yanlis')).toThrow('Sertifika parolası yanlış')
  expect(() => openP12(Buffer.from('merhaba'), '')).toThrow('geçerli bir sertifika dosyası değil')
  expect(certInfo(key('eski').cert).problem).toBe('Sertifikanın süresi dolmuş.')
  expect(certInfo(key('rsa').cert)).toMatchObject({ problem: null, qualified: true })
  expect(certInfo(key('rsa').pool.find((c) => certInfo(c).name.startsWith('Sahte'))!).problem).toContain('kuruluş')
  await expect(sign(await makePdf({ password: 'x' }))).rejects.toThrow('Parolalı')
  expect(pdfTime("D:20261224183000+03'00'")).toBe(Date.UTC(2026, 11, 24, 15, 30))
})

test('onay imzası: izin düzeyi yazılır, yalnızca ilk imzada olur, 1. düzeyde yeni imza eklenemez', async () => {
  const k = key('rsa')
  const make = (pdf: Uint8Array, certify: number): Promise<Uint8Array> => signPdf(pdf, { page: 0, rect: { x: 60, y: 600, w: 200, h: 70 }, image: PNG, name: 'x', reason: '', certify }, 12288, (d) => buildCms(d, k, ''))
  const open = await make(await makePdf(), 2)
  keep('onayli.pdf', open)
  expect((await reports(open))[0]).toMatchObject({ state: 'ok', certified: 2, later: 'none' })
  expect((await reports(await sign(open))).map((r) => [r.state, r.certified, r.later])).toEqual([['ok', 2, 'signature'], ['ok', 0, 'none']])
  await expect(make(await sign(await makePdf()), 1)).rejects.toThrow('ilk imza olmalı')
  await expect(sign(await make(await makePdf({ compress: true }), 1))).rejects.toThrow('değişikliğe kapatılarak')
})

test('kullanıcının tanıttığı sertifika güvenilir sayılır', async () => {
  const c = readCertificate(readFileSync(`${D}/ca.pem`))
  expect(c).toMatchObject({ name: 'Sahte Test Köku' })
  expect(() => readCertificate(Buffer.from('x'))).toThrow('sertifika bulunamadı')
  const out = await sign(await makePdf())
  trustAlso([c.der])
  try { expect((await reports(out))[0].trusted).toBe(true) } finally { useRoots(undefined) }
  expect((await reports(out))[0].trusted).toBe(false)
})
