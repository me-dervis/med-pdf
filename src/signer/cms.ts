import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { fromBER, type Sequence } from 'asn1js'
import { Certificate } from 'pkijs'
import { chainOf, SignError } from './certificate'
import { int, nul, octets, oid, seq, setOf, tlv, uint } from './der'
import { checkTimestamp } from './verify'

export interface SigningKey {
  cert: Uint8Array
  /** Zinciri tamamlamak için eldeki diğer sertifikalar. */
  pool: Uint8Array[]
  /** SHA-256 ile imzalar. RSA için PKCS#1 v1.5, EC için DER kodlu ECDSA döner. */
  sign(data: Uint8Array): Promise<Uint8Array>
}
const SHA256 = seq(oid('2.16.840.1.101.3.4.2.1'), nul)
const sha256 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest()

/** PAdES B-B, zaman damgası adresi verilirse B-T düzeyinde ayrık CMS imzası. */
export async function buildCms(digest: Uint8Array, key: SigningKey, tsa: string): Promise<Buffer> {
  const x = new X509Certificate(key.cert)
  const type = x.publicKey.asymmetricKeyType
  if (type !== 'rsa' && type !== 'ec') throw new SignError('Bu sertifikanın anahtar türü desteklenmiyor.')
  const attr = (id: string, value: Uint8Array): Buffer => seq(oid(id), tlv(0x31, value))
  const attrs = setOf(
    attr('1.2.840.113549.1.9.3', oid('1.2.840.113549.1.7.1')),
    attr('1.2.840.113549.1.9.4', octets(digest)),
    // signingCertificateV2: imzayı tam olarak bu sertifikaya bağlar
    attr('1.2.840.113549.1.9.16.2.47', seq(seq(seq(octets(sha256(key.cert))))))
  )
  const signature = Buffer.from(await key.sign(attrs))
  const parsed = Certificate.fromBER(key.cert as Uint8Array<ArrayBuffer>)
  const signer = [
    int(1),
    seq(Buffer.from(parsed.issuer.toSchema().toBER()), uint(Buffer.from(parsed.serialNumber.valueBlock.valueHexView))),
    SHA256,
    Buffer.concat([Buffer.from([0xa0]), attrs.subarray(1)]),
    type === 'rsa' ? seq(oid('1.2.840.113549.1.1.1'), nul) : seq(oid('1.2.840.10045.4.3.2')),
    octets(signature)
  ]
  if (tsa) signer.push(tlv(0xa1, attr('1.2.840.113549.1.9.16.2.14', await timestamp(signature, tsa))))
  const certs = chainOf(key.cert, key.pool).map((c) => c.raw)
  return seq(oid('1.2.840.113549.1.7.2'), tlv(0xa0, seq(
    int(1), setOf(SHA256), seq(oid('1.2.840.113549.1.7.1')), tlv(0xa0, ...certs), setOf(seq(...signer)))))
}

/** RFC 3161. Sunucuya yalnızca imzanın özeti gider, belge gitmez. */
async function timestamp(signature: Uint8Array, url: string): Promise<Buffer> {
  if (!/^https?:\/\//i.test(url)) throw new SignError('Zaman damgası adresi http:// ya da https:// ile başlamalı.')
  const nonce = randomBytes(8)
  nonce[0] = (nonce[0] & 0x7f) | 0x40
  const body = seq(int(1), seq(SHA256, octets(sha256(signature))), uint(nonce), Buffer.from([1, 1, 0xff]))
  let reply: Uint8Array<ArrayBuffer>
  try {
    const r = await fetch(url, { method: 'POST', body: new Uint8Array(body), headers: { 'content-type': 'application/timestamp-query' }, signal: AbortSignal.timeout(20_000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    reply = new Uint8Array(await r.arrayBuffer())
  } catch { throw new SignError('Zaman damgası sunucusuna ulaşılamadı. Adresi denetle ya da zaman damgası olmadan imzala.') }
  try {
    const parts = (fromBER(reply).result as Sequence).valueBlock.value
    const status = Buffer.from(((parts[0] as Sequence).valueBlock.value[0] as unknown as { valueBlock: { valueHexView: Uint8Array } }).valueBlock.valueHexView)
    if (status.at(-1)! > 1 || !parts[1]) throw new Error('ret')
    const token = Buffer.from((parts[1] as unknown as { valueBeforeDecodeView: Uint8Array }).valueBeforeDecodeView)
    const ts = checkTimestamp(token, signature)
    if (!ts.nonce?.equals(nonce)) throw new Error('nonce')
    return token
  } catch { throw new SignError('Zaman damgası sunucusu geçerli bir yanıt vermedi.') }
}
