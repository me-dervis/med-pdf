import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PDFArray, PDFDict, PDFName, PDFRef, PDFString } from '@cantoo/pdf-lib'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import type { RevocationMode, SignatureReport } from '../src/shared/types'
import { buildCms } from '../src/signer/cms'
import { openP12 } from '../src/signer/p12'
import { addValidationData, signPdf } from '../src/signer/pdf-sign'
import { chainOf } from '../src/signer/certificate'
import { chainStatus, gather, merge, noEvidence, type Evidence } from '../src/signer/revocation'
import { laterChange, loadPdf } from '../src/signer/revisions'
import { timestampSigner, useRoots, verifyAll } from '../src/signer/verify'
import { makePdf, PNG } from './fixtures'

const D = 'tests/sahte-sertifika'
const run = promisify(execFile)
const der = (n: string): Buffer => new X509Certificate(readFileSync(`${D}/${n}.pem`)).raw
let m: Awaited<ReturnType<typeof loadPdfium>>
let tmp: string
let server: Server
/** ocsp: 'V' geçerli, 'R...' iptal tarihi, null yanıt yok */
let ocsp: string | null
let signer: string
let subCrl: string | null
let hits: string[]

beforeAll(async () => {
  m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
  tmp = mkdtempSync(join(tmpdir(), 'medpdf-test-'))
  const unix = (n: string): string => join(tmp, n).replaceAll('\\', '/')
  writeFileSync(join(tmp, 'tsa.cnf'), `[tsa]\ndefault_tsa=t\n[t]\nserial=${unix('serial')}\nsigner_digest=sha256\ndefault_policy=1.2.3.4\ndigests=sha256\nordering=no\ntsa_name=no\ness_cert_id_alg=sha256\n`)
  writeFileSync(join(tmp, 'serial'), '01')
  server = createServer(async (q, r) => {
    const name = q.url!.slice(1)
    hits.push(name)
    const parts: Buffer[] = []
    for await (const c of q) parts.push(c as Buffer)
    const send = (b: Buffer | null): void => { r.writeHead(b ? 200 : 503).end(b ?? '') }
    if (name === 'tsa') {
      writeFileSync(join(tmp, 'q.tsq'), Buffer.concat(parts))
      await run('openssl', ['ts', '-reply', '-config', join(tmp, 'tsa.cnf'), '-queryfile', join(tmp, 'q.tsq'), '-signer', `${D}/tsa-uzun.pem`, '-inkey', `${D}/tsa-uzun.key`, '-out', join(tmp, 'r.tsr')])
      return send(readFileSync(join(tmp, 'r.tsr')))
    }
    if (name === 'ocsp') {
      if (!ocsp) return send(null)
      const serial = new X509Certificate(readFileSync(`${D}/uzun.pem`)).serialNumber
      writeFileSync(join(tmp, 'index.txt'), `${ocsp[0]}\t500101000000Z\t${ocsp.slice(1)}\t${serial}\tunknown\t/CN=x\n`)
      writeFileSync(join(tmp, 'o.req'), Buffer.concat(parts))
      await run('openssl', ['ocsp', '-index', join(tmp, 'index.txt'), '-CA', `${D}/ara.pem`, '-rsigner', `${D}/${signer}.pem`, '-rkey', `${D}/${signer}.key`, '-reqin', join(tmp, 'o.req'), '-respout', join(tmp, 'o.res'), '-ndays', '1'])
      return send(readFileSync(join(tmp, 'o.res')))
    }
    if (name === 'ara.cer') return send(der('ara'))
    if (name === 'kok.cer') return send(der('ca'))
    if (name === 'kok.crl') return send(readFileSync(`${D}/kok.crl`))
    if (name === 'ara.crl') return send(subCrl ? readFileSync(`${D}/${subCrl}`) : null)
    send(null)
  }).listen(48213, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  useRoots([der('ca')])
})
afterAll(() => { useRoots(undefined); server.close(); rmSync(tmp, { recursive: true, force: true }) })
beforeEach(() => { ocsp = 'V'; signer = 'ocsp'; subCrl = null; hits = [] })

const field = { page: 0, rect: { x: 60, y: 600, w: 200, h: 70 }, image: PNG, name: 'x', reason: '' }
const key = openP12(readFileSync(`${D}/uzun.p12`), 'sahte')
/** İmza sürecinin yaptığı sıra: kanıt topla, imzala, doğrulama verisini ekle. */
async function sign(pdf: Uint8Array, stamped = true): Promise<{ pdf: Uint8Array; ev: Evidence }> {
  const ev = noEvidence()
  await gather(key.cert, key.pool, ev, Date.now())
  const k = { ...key, pool: [...key.pool, ...ev.certs] }
  let cms!: Buffer
  const signed = await signPdf(pdf, field, 32768, async (d) => (cms = await buildCms(d, k, stamped ? 'http://127.0.0.1:48213/tsa' : '')))
  if (!stamped) return { pdf: signed, ev }
  const t = timestampSigner(cms)!
  await gather(t.cert, t.pool, ev, Date.now())
  const certs = [...chainOf(k.cert, k.pool), ...chainOf(t.cert, [...t.pool, ...ev.certs])].map((c) => c.raw)
  return { pdf: await addValidationData(signed, merge({ ...ev, certs })), ev }
}
async function check(pdf: Uint8Array, mode: RevocationMode = 'offline', ev = noEvidence()): Promise<SignatureReport[]> {
  const d = PdfDocument.open(m, pdf)
  const raw = d.signatures()
  d.close()
  return (await verifyAll(pdf, raw, mode, ev)).reports
}
const status = (ev: Evidence, at = Date.now()) => chainStatus(key.cert, key.pool, ev, at)
const fetched = async (): Promise<Evidence> => { const ev = noEvidence(); await gather(key.cert, key.pool, ev, Date.now()); return ev }

test.each([true, false])('uzun süreli imza internet olmadan doğrulanır (sıkıştırılmış: %s)', async (compress) => {
  const { pdf } = await sign(await makePdf({ compress }))
  if (process.env.IMZA_CIKTI) writeFileSync(join(process.env.IMZA_CIKTI, `uzun-${compress}.pdf`), pdf)
  hits = []
  expect((await check(pdf))[0]).toMatchObject({ state: 'ok', later: 'validation', trusted: true, timeSource: 'timestamp', revocation: 'good', longTerm: true })
  expect(hits).toEqual([])
  // Üstüne ikinci imza atılabilir; ilki bozulmaz.
  const again = (await sign(pdf)).pdf
  expect((await check(again)).map((r) => [r.state, r.later, r.longTerm])).toEqual([['ok', 'signature', true], ['ok', 'validation', true]])
})

test('OCSP yanıt vermezse iptal listesine bakılır', async () => {
  ocsp = null
  expect(status(await fetched()).state).toBe('unknown')
  subCrl = 'ara.crl'
  expect(status(await fetched()).state).toBe('good')
  subCrl = 'ara-iptal.crl'
  expect(status(await fetched())).toEqual({ state: 'revoked', at: Date.UTC(2026, 5, 1) })
  subCrl = 'ara-buyuk.crl' // 5000 kayıt, kapsamı bu sertifikanın adresi
  expect(status(await fetched())).toEqual({ state: 'revoked', at: Date.UTC(2026, 5, 1) })
  subCrl = 'ara-parca.crl'
  expect(status(await fetched()).state).toBe('good')
  subCrl = 'ara-baska-parca.crl' // başka parçada bulunmamak bir şey kanıtlamaz
  expect(status(await fetched()).state).toBe('unknown')
})

test('iptal edilmiş sertifika yakalanır', async () => {
  const { pdf } = await sign(await makePdf(), false)
  expect((await check(pdf))[0].revocation).toBe('unknown')
  ocsp = 'R260601000000Z'
  expect((await check(pdf, 'auto'))[0]).toMatchObject({ state: 'ok', revocation: 'revoked', revokedAt: Date.UTC(2026, 5, 1) })
})

test('damgadan sonraki iptal eski imzayı geçersiz kılmaz, damgasızı kılar', async () => {
  const [stamped, plain] = [(await sign(await makePdf())).pdf, (await sign(await makePdf(), false)).pdf]
  const later = new Date(Date.now() + 60_000)
  ocsp = `R${later.toISOString().slice(2, 19).replace(/[-T:]/g, '')}Z`
  vi.useFakeTimers({ now: Date.now() + 3600_000, toFake: ['Date'] })
  try {
    const ev = await fetched()
    expect(ev.ocsps.length).toBe(1)
    expect((await check(stamped, 'offline', ev))[0]).toMatchObject({ revocation: 'good', longTerm: true })
    expect((await check(plain, 'offline', ev))[0]).toMatchObject({ revocation: 'revoked' })
  } finally { vi.useRealTimers() }
})

test('yetkisiz birinin imzaladığı "geçerli" yanıtı kabul edilmez', async () => {
  signer = 'tsa-uzun'
  const ev = await fetched()
  expect(hits).toContain('ocsp')
  expect(ev.ocsps).toEqual([])
  expect(status(ev).state).toBe('unknown')
})

test('tanınmayan kuruma belge açılırken sorulmaz, kullanıcı isterse sorulur', async () => {
  const { pdf } = await sign(await makePdf(), false)
  useRoots([])
  try {
    hits = []
    expect((await check(pdf, 'auto'))[0]).toMatchObject({ trusted: false, revocation: 'unknown' })
    expect(hits).toEqual([])
    expect((await check(pdf, 'force'))[0]).toMatchObject({ trusted: false, revocation: 'good' })
  } finally { useRoots([der('ca')]) }
})

test('imzadan sonra gizlice eklenen içerik doğrulama verisi sanılmaz', async () => {
  const { pdf } = await sign(await makePdf())
  const N = (s: string): PDFName => PDFName.of(s)
  const level = async (out: Uint8Array): Promise<string> => laterChange(out, pdf.length, await loadPdf(out))
  /** pdf-sign'ın yazıcısıyla değil, elle eklenen klasik bir bölüm. */
  const append = (objects: Record<number, string>, root: string, extra = ''): Buffer => {
    const base = Buffer.from(pdf)
    const prev = [...base.toString('latin1').matchAll(/startxref\s+(\d+)/g)].at(-1)![1]
    let out = base.toString('latin1')
    const at: Record<number, number> = {}
    for (const [n, body] of Object.entries(objects)) { at[Number(n)] = out.length; out += `${n} 0 obj\n${body}\nendobj\n` }
    out += extra
    const x = out.length
    out += `xref\n${Object.entries(at).map(([n, o]) => `${n} 1\n${String(o).padStart(10, '0')} 00000 n\r\n`).join('')}trailer\n<</Size 900/Root ${root}/Prev ${prev}>>\nstartxref\n${x}\n%%EOF\n`
    return Buffer.from(out, 'latin1')
  }
  const doc = await loadPdf(pdf)
  const root = String(doc.context.trailerInfo.Root)
  const page = doc.getPage(0)
  const n = page.ref.objectNumber
  expect(await level(append({ 800: '<</Type/Extra>>' }, root))).toBe('validation')

  const annots = page.node.lookup(N('Annots'), PDFArray)
  const withAnnots = (a: string): string => { const c = page.node.clone(doc.context); c.set(N('Annots'), PDFString.of('X')); return c.toString().replace('(X)', a) }
  const list = annots.asArray().map(String).join(' ')
  const note = '<</Type/Annot/Subtype/FreeText/Rect[0 0 500 500]/Contents(sahte)>>'
  expect(await level(append({ [n]: withAnnots(`[${list} 800 0 R]`), 800: note }, root))).toBe('other')
  // Sahte imza alanı: V bir imza değil
  expect(await level(append({ [n]: withAnnots(`[${list} 800 0 R]`), 800: '<</Subtype/Widget/FT/Sig/Rect[0 0 500 500]/V 801 0 R>>', 801: '<</Type/Sig>>' }, root))).toBe('other')
  // İçerik akışını değiştirme
  const contents = [page.node.get(N('Contents'))].flatMap((c) => c instanceof PDFRef ? [c] : c instanceof PDFArray ? c.asArray() as PDFRef[] : [])[0]
  expect(await level(append({ [contents.objectNumber]: '<</Length 0>>\nstream\n\nendstream' }, root))).toBe('other')
  // Kökü değiştirme
  expect(await level(append({ 800: '<</Type/Catalog/Pages 801 0 R>>', 801: '<</Type/Pages/Kids[]/Count 0>>' }, '800 0 R'))).toBe('other')
  // Tabloda görünmeyen, yalnızca dosyayı baştan tarayan okuyucuların göreceği nesne
  expect(await level(append({ 800: '<</A 1>>' }, root, `${n} 0 obj\n${withAnnots('[]')}\nendobj\n`))).toBe('other')
  expect(doc.catalog.lookup(N('DSS')) instanceof PDFDict).toBe(true)
})
