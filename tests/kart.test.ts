// Firefox'un yazılımsal kart modülü (NSS softokn3) gerçek bir PKCS#11 sürücüsüdür. Kullanıcının kartına dokunulmaz.
import koffi from 'koffi'
import { createPrivateKey } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import forge from 'node-forge'
import { expect, test } from 'vitest'
import { loadPdfium, PdfDocument } from '../src/engine/pdf-document'
import { buildCms } from '../src/signer/cms'
import { openP12 } from '../src/signer/p12'
import { signPdf } from '../src/signer/pdf-sign'
import { listCards, Pkcs11, withCardKey } from '../src/signer/pkcs11'
import { verifySignature } from '../src/signer/verify'
import { makePdf, PNG } from './fixtures'

const FF = 'C:\\Program Files\\Mozilla Firefox'
const ulb = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }

test.skipIf(process.platform !== 'win32' || !existsSync(join(FF, 'softokn3.dll')))('kart modülüyle imzalar, yanlış PIN\'i bir kez dener', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'medpdf-test-'))
  process.env.PATH = `${FF};${process.env.PATH}`
  // NSS'in genişletilmiş başlatma yapısı: 4 işlev, bayraklar, parametre metni, ayrılmış alan
  const text = koffi.alloc('uint8', 1024)
  koffi.encode(text, 'char', `configdir='sql:${dir.replaceAll('\\', '/')}' certPrefix='' keyPrefix='' secmod='secmod.db' flags= \0`, 1000)
  const args = koffi.alloc('uint8', 64)
  const raw = Buffer.alloc(52); raw.writeUInt32LE(2, 32); raw.writeBigUInt64LE(koffi.address(text), 36)
  koffi.encode(args, 'uint8', Array.from(raw), 52)
  const p = new Pkcs11(join(FF, 'softokn3.dll'), args)
  try {
    const slot = p.slots().at(-1)!
    p.session(slot, 6, (s) => {
      p.login(s, 0, '')
      const pin = koffi.alloc('uint8', 4); koffi.encode(pin, 'uint8', [...Buffer.from('1234')], 4)
      p.raw(10, koffi.proto('ulong', ['ulong', 'void *', 'ulong']), s, pin, 4)
      p.call('Logout', s)
      p.login(s, 1, '1234')
      const k = openP12(readFileSync('tests/sahte-sertifika/rsa.p12'), 'sahte')
      const asn = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(readFileSync('tests/sahte-sertifika/rsa.p12').toString('latin1')), false, 'sahte')
      const pk = asn.safeContents.flatMap((c) => c.safeBags).find((b) => b.key)!.key!
      const jwk = createPrivateKey(forge.pki.privateKeyToPem(pk)).export({ format: 'jwk' })
      const n = (x: string | undefined): Buffer => Buffer.from(x!, 'base64url')
      const cert = forge.pki.certificateFromAsn1(forge.asn1.fromDer(Buffer.from(k.cert).toString('latin1')))
      const der = (a: forge.asn1.Asn1): Buffer => Buffer.from(forge.asn1.toDer(a).getBytes(), 'latin1')
      const id = Buffer.from('a1b2', 'hex')
      const yes = Buffer.from([1])
      const add = (a: [number, Uint8Array][]): void => {
        const t = p.template(a); const h = koffi.alloc('ulong', 1)
        p.raw(20, koffi.proto('ulong', ['ulong', 'void *', 'ulong', 'void *']), s, t.ptr, t.count, h)
      }
      const c = forge.pki.certificateToAsn1(cert).value[0] as forge.asn1.Asn1
      const parts = c.value as forge.asn1.Asn1[]
      add([[0, ulb(1)], [1, yes], [0x80, ulb(0)], [0x102, id], [3, Buffer.from('imza')], [0x101, der(parts[5])], [0x81, der(parts[3])], [0x82, der(parts[1])], [0x11, k.cert]])
      add([[0, ulb(3)], [1, yes], [2, yes], [0x103, yes], [0x100, ulb(0)], [0x102, id], [0x108, yes], [0x105, yes], [0x120, n(jwk.n)], [0x122, n(jwk.e)], [0x123, n(jwk.d)],
        [0x124, n(jwk.p)], [0x125, n(jwk.q)], [0x126, n(jwk.dp)], [0x127, n(jwk.dq)], [0x128, n(jwk.qi)]])
      p.call('Logout', s)
    })
    const card = listCards(p, 'x').find((c) => c.slot === slot)!
    expect(card.certs).toMatchObject([{ id: 'a1b2', name: 'Ayşe Işık', problem: null }])

    const pdf = await makePdf()
    const go = (pin: string): Promise<Uint8Array> => withCardKey(p, slot, 'a1b2', pin, (key) =>
      signPdf(pdf, { page: 0, rect: { x: 50, y: 50, w: 200, h: 70 }, image: PNG, name: 'Ayşe Işık', reason: '' }, 12288, (d) => buildCms(d, key, '')))
    await expect(go('9999')).rejects.toThrow('PIN yanlış')
    const out = await go('1234')
    const m = await loadPdfium(readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm')))
    const d = PdfDocument.open(m, out)
    expect(verifySignature(out, d.signatures()[0])).toMatchObject({ state: 'ok', name: 'Ayşe Işık' })
    d.close()
  } finally { p.close(); rmSync(dir, { recursive: true, force: true }) }
})
