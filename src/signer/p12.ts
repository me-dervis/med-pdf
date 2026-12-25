import { createPrivateKey, sign, X509Certificate } from 'node:crypto'
import forge from 'node-forge'
import type { SigningKey } from './cms'
import { SignError } from './certificate'

/** .p12 / .pfx dosyasından imza anahtarını çıkarır. Eski RC2 ve 3DES korumalı dosyalar da okunur. */
export function openP12(bytes: Uint8Array, password: string): SigningKey {
  const bin = (b: Uint8Array): string => Buffer.from(b).toString('latin1')
  const der = (a: forge.asn1.Asn1): Buffer => Buffer.from(forge.asn1.toDer(a).getBytes(), 'latin1')
  let asn1: forge.asn1.Asn1
  try { asn1 = forge.asn1.fromDer(bin(bytes)) } catch { throw new SignError('Bu dosya geçerli bir sertifika dosyası değil.') }
  let p12: forge.pkcs12.Pkcs12Pfx
  try { p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password) } catch (e) {
    throw new SignError(/password|mac/i.test((e as Error).message) ? 'Sertifika parolası yanlış.' : 'Bu sertifika dosyası okunamadı.')
  }
  const bags = p12.safeContents.flatMap((c) => c.safeBags)
  const certs = bags.filter((b) => b.type === forge.pki.oids.certBag)
    .map((b) => b.cert ? der(forge.pki.certificateToAsn1(b.cert)) : der(b.asn1))
  for (const b of bags) {
    if (b.type !== forge.pki.oids.keyBag && b.type !== forge.pki.oids.pkcs8ShroudedKeyBag) continue
    const pkcs8 = b.key ? der(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(b.key))) : der(b.asn1)
    const key = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
    const cert = certs.find((c) => new X509Certificate(c).checkPrivateKey(key))
    if (cert) return { cert, pool: certs, sign: async (data) => sign('sha256', data, key) }
  }
  throw new SignError('Dosyada özel anahtarı olan bir sertifika yok.')
}
