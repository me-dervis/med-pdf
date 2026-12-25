import { X509Certificate } from 'node:crypto'
import { Certificate } from 'pkijs'
import type { CertInfo } from '../shared/types'

/** Kullanıcıya anlatılabilecek imza hatası. */
export class SignError extends Error {}

const field = (dn: string, key: string): string => dn.split('\n').find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1) ?? ''
export const commonName = (dn: string): string => field(dn, 'CN') || field(dn, 'O') || 'Adsız sertifika'

/** PEM ya da DER sertifika dosyası. */
export function readCertificate(bytes: Uint8Array): { der: Uint8Array; id: string; name: string; issuer: string; validTo: number } {
  let x: X509Certificate
  try { x = new X509Certificate(bytes) } catch { throw new SignError('Bu dosyada bir sertifika bulunamadı.') }
  return { der: x.raw, id: x.fingerprint256, name: commonName(x.subject), issuer: commonName(x.issuer), validTo: Date.parse(x.validTo) }
}

export function certInfo(der: Uint8Array): CertInfo {
  const x = new X509Certificate(der)
  const from = Date.parse(x.validFrom)
  const to = Date.parse(x.validTo)
  const exts = Certificate.fromBER(der as Uint8Array<ArrayBuffer>).extensions ?? []
  const usage = exts.find((e) => e.extnID === '2.5.29.15')
  // BIT STRING: [3, uzunluk, boş bit sayısı, bitler]; ilk iki bit digitalSignature ve nonRepudiation
  const canSign = !usage || ((usage.extnValue.valueBlock.valueHexView[3] ?? 0) & 0xc0) !== 0
  const qc = exts.find((e) => e.extnID === '1.3.6.1.5.5.7.1.3')
  const now = Date.now()
  return {
    name: commonName(x.subject), issuer: commonName(x.issuer), validTo: to,
    qualified: !!qc && Buffer.from(qc.extnValue.valueBlock.valueHexView).includes(Buffer.from('060604008e460101', 'hex')),
    problem: x.ca ? 'Bu bir kuruluş sertifikası; imza için kişisel sertifika gerekir.'
      : !canSign ? 'Bu sertifika imzalama için verilmemiş.'
        : now > to ? 'Sertifikanın süresi dolmuş.' : now < from ? 'Sertifika henüz geçerli değil.' : null
  }
}

/** İmza sertifikasından köke doğru, eldeki sertifikalarla kurulabilen zincir. */
export function chainOf(leaf: Uint8Array, pool: Uint8Array[]): X509Certificate[] {
  const all = pool.flatMap((d) => { try { return [new X509Certificate(d)] } catch { return [] } })
  const chain = [new X509Certificate(leaf)]
  while (chain.length < 8) {
    const c = chain.at(-1)!
    if (c.checkIssued(c)) break
    const up = all.find((p) => p.ca && c.checkIssued(p) && c.verify(p.publicKey))
    if (!up || chain.some((x) => x.fingerprint256 === up.fingerprint256)) break
    chain.push(up)
  }
  return chain
}
