import { createHash, verify, X509Certificate, type KeyObject } from 'node:crypto'
import { BasicOCSPResponse, Certificate, OCSPResponse } from 'pkijs'
import { chainOf } from './certificate'
import { children, decodeOid, decodeTime, nul, octets, oid, seq, uint, type Node } from './der'

/** İptal kanıtları. Her biri veren kurumca imzalıdır; nereden geldiğine güvenilmez, imzası denetlenir. */
export interface Evidence { certs: Uint8Array[]; ocsps: Uint8Array[]; crls: Uint8Array[] }
export const noEvidence = (): Evidence => ({ certs: [], ocsps: [], crls: [] })
export const merge = (...all: Evidence[]): Evidence => {
  const unique = (l: Uint8Array[]): Uint8Array[] => [...new Map(l.map((b) => [createHash('sha256').update(b).digest('hex'), b])).values()]
  return { certs: unique(all.flatMap((e) => e.certs)), ocsps: unique(all.flatMap((e) => e.ocsps)), crls: unique(all.flatMap((e) => e.crls)) }
}
export type Status = { state: 'good' | 'unknown' } | { state: 'revoked'; at: number }

const bytes = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b)
const parse = (x: X509Certificate): Certificate => Certificate.fromBER(bytes(x.raw))
const SIGNATURES: Record<string, string> = {
  '1.2.840.113549.1.1.11': 'sha256', '1.2.840.113549.1.1.12': 'sha384', '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.10045.4.3.2': 'sha256', '1.2.840.10045.4.3.3': 'sha384', '1.2.840.10045.4.3.4': 'sha512'
}
const signedBy = (key: KeyObject, alg: string, data: Uint8Array, sig: Uint8Array): boolean =>
  !!SIGNATURES[alg] && verify(SIGNATURES[alg], data, key, sig)

const MINUTE = 60_000
interface Fact { revoked: number | null; from: number; to: number }

function ocspFact(der: Uint8Array, cert: X509Certificate, issuer: X509Certificate): Fact | null {
  const outer = OCSPResponse.fromBER(bytes(der))
  if (outer.responseStatus.valueBlock.valueDec !== 0 || !outer.responseBytes) return null
  const r = BasicOCSPResponse.fromBER(bytes(outer.responseBytes.response.valueBlock.valueHexView))
  const ca = parse(issuer)
  const leaf = parse(cert)
  const single = r.tbsResponseData.responses.find(({ certID: id }) => {
    const h = ({ '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256' } as Record<string, string>)[id.hashAlgorithm.algorithmId]
    const same = (data: Uint8Array, want: Uint8Array): boolean => createHash(h).update(data).digest().equals(Buffer.from(want))
    return !!h && id.serialNumber.isEqual(leaf.serialNumber)
      && same(new Uint8Array(ca.subject.toSchema().toBER()), id.issuerNameHash.valueBlock.valueHexView)
      && same(ca.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHexView, id.issuerKeyHash.valueBlock.valueHexView)
  })
  if (!single) return null
  // Yanıtı ya sertifikayı veren kurum ya da onun bu iş için yetkilendirdiği sertifika imzalar.
  const made = r.tbsResponseData.producedAt.getTime()
  const delegates = (r.certs ?? []).map((c) => new X509Certificate(Buffer.from(c.toSchema().toBER()))).filter((c) =>
    c.checkIssued(issuer) && c.verify(issuer.publicKey) && !!c.keyUsage?.includes('1.3.6.1.5.5.7.3.9')
    && made >= Date.parse(c.validFrom) && made <= Date.parse(c.validTo))
  const sig = r.signature.valueBlock.valueHexView
  if (![issuer, ...delegates].some((c) => signedBy(c.publicKey, r.signatureAlgorithm.algorithmId, r.tbsResponseData.tbsView, sig))) return null
  const from = single.thisUpdate.getTime()
  const to = single.nextUpdate?.getTime() ?? from + 24 * 60 * MINUTE
  const status = single.certStatus as { idBlock: { tagNumber: number }; valueBlock: { value?: { toDate(): Date }[] } }
  if (status.idBlock.tagNumber === 0) return { revoked: null, from, to }
  if (status.idBlock.tagNumber === 1) return { revoked: status.valueBlock.value![0].toDate().getTime(), from, to }
  return null
}

const equal = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0
/** Sertifikanın seri numarası ile konu adının özgün baytları. */
function identity(x: X509Certificate): { serial: Uint8Array; subject: Uint8Array } {
  const tbs = [...children([...children([...children(x.raw)][0].body)][0].body)]
  const i = tbs[0].tag === 0xa0 ? 1 : 0
  return { serial: tbs[i].body, subject: tbs[i + 4].raw }
}

function crlFact(der: Uint8Array, cert: X509Certificate, issuer: X509Certificate): Fact | null {
  const [tbs, alg, sig] = [...children([...children(der)][0].body)]
  const f = [...children(tbs.body)]
  let i = f[0].tag === 2 ? 1 : 0
  i++ // imza algoritması
  if (!equal(f[i++].raw, identity(issuer).subject)) return null
  if (!signedBy(issuer.publicKey, decodeOid([...children(alg.body)][0].body), tbs.raw, sig.body.subarray(1))) return null
  const from = decodeTime(f[i++])
  const to = f[i] && (f[i].tag === 0x17 || f[i].tag === 0x18) ? decodeTime(f[i++]) : from + 24 * 60 * MINUTE
  const list = f[i]?.tag === 0x30 ? f[i++] : null
  for (const e of f[i]?.tag === 0xa0 ? children([...children(f[i].body)][0].body) : []) {
    const parts = [...children(e.body)]
    if (decodeOid(parts[0].body) !== '2.5.29.28') { if (parts[1].tag === 1 && parts[1].body[0]) return null; continue }
    // Yalnızca bir kısım sertifikayı kapsayan listede bulunmamak, iptal edilmediğini göstermez.
    for (const s of children([...children(parts.at(-1)!.body)][0].body)) {
      if (s.tag === 0xa0) {
        const names = [...children(s.body)][0]
        const uris = names?.tag === 0xa0 ? [...children(names.body)].filter((n) => n.tag === 0x86).map((n) => Buffer.from(n.body).toString('latin1')) : []
        if (!addresses(cert).crl.some((u) => uris.includes(u))) return null
      } else if (s.tag === 0x81) { if (cert.ca) return null } else if (s.tag === 0x82) { if (!cert.ca) return null } else return null
    }
  }
  const { serial } = identity(cert)
  for (const r of list ? children(list.body) : []) {
    const it = children(r.body)
    if (equal((it.next().value as Node).body, serial)) return { revoked: decodeTime(it.next().value as Node), from, to }
  }
  return { revoked: null, from, to }
}

/** Sertifikanın `at` anındaki durumu. */
function certStatus(cert: X509Certificate, issuer: X509Certificate, ev: Evidence, at: number): Status {
  const read = (list: Uint8Array[], f: typeof ocspFact): Fact[] => list.flatMap((d) => { try { return f(d, cert, issuer) ?? [] } catch { return [] } })
  const facts = [...read(ev.ocsps, ocspFact), ...read(ev.crls, crlFact)].filter((f) => f.from <= Date.now() + 5 * MINUTE)
  const dates = facts.flatMap((f) => f.revoked !== null && f.revoked <= at ? [f.revoked] : [])
  if (dates.length) return { state: 'revoked', at: Math.min(...dates) }
  // Kurumlar süresi dolan sertifikaların kaydını silebilir; o tarihten sonraki "temiz" yanıt bir şey kanıtlamaz.
  const good = facts.some((f) => at <= f.to + 5 * MINUTE && f.from <= Date.parse(cert.validTo))
  return { state: good ? 'good' : 'unknown' }
}

const selfSigned = (c: X509Certificate): boolean => c.checkIssued(c)

/** Kökün altındaki bütün zincirin durumu. Birinin iptali, imza sertifikasını da geçersiz kılar. */
export function chainStatus(cert: Uint8Array, pool: Uint8Array[], ev: Evidence, at: number): Status {
  const chain = chainOf(cert, [...pool, ...ev.certs])
  const all = chain.slice(0, -1).map((c, i) => certStatus(c, chain[i + 1], ev, at))
  return all.find((s) => s.state === 'revoked')
    ?? { state: all.length && selfSigned(chain.at(-1)!) && all.every((s) => s.state === 'good') ? 'good' : 'unknown' }
}

// --- internetten alma

async function get(url: string, limit: number, body?: Uint8Array): Promise<Uint8Array> {
  if (!/^https?:\/\//i.test(url)) throw new Error('Desteklenmeyen adres')
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), credentials: 'omit',
    ...(body && { method: 'POST', body: bytes(body), headers: { 'content-type': 'application/ocsp-request' } }) })
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`)
  const parts: Uint8Array[] = []
  let n = 0
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) { n += p.length; if (n > limit) throw new Error('Yanıt çok büyük'); parts.push(p) }
  return Buffer.concat(parts)
}
/** Metin (PEM) olarak yayımlananları da okur. */
const toDer = (b: Uint8Array): Buffer => {
  const pem = /-----BEGIN [^-]+-----([\s\S]+?)-----END/.exec(Buffer.from(b.subarray(0, 40)).includes('-----BEGIN') ? Buffer.from(b).toString('latin1') : '')
  return pem ? Buffer.from(pem[1], 'base64') : Buffer.from(b)
}

function addresses(cert: X509Certificate): { ocsp: string[]; issuer: string[]; crl: string[] } {
  const exts = parse(cert).extensions ?? []
  const value = (id: string): unknown => exts.find((e) => e.extnID === id)?.parsedValue
  type Name = { type: number; value: string }
  const access = (value('1.3.6.1.5.5.7.1.1') as { accessDescriptions?: { accessMethod: string; accessLocation: Name }[] } | undefined)?.accessDescriptions ?? []
  const points = (value('2.5.29.31') as { distributionPoints?: { distributionPoint?: Name[] }[] } | undefined)?.distributionPoints ?? []
  const urls = (l: Name[]): string[] => l.filter((n) => n.type === 6 && /^https?:/i.test(n.value)).map((n) => n.value).slice(0, 3)
  const by = (id: string): string[] => urls(access.filter((a) => a.accessMethod === id).map((a) => a.accessLocation))
  return { ocsp: by('1.3.6.1.5.5.7.48.1'), issuer: by('1.3.6.1.5.5.7.48.2'), crl: urls(points.flatMap((p) => Array.isArray(p.distributionPoint) ? p.distributionPoint : [])) }
}

function ocspRequest(cert: X509Certificate, issuer: X509Certificate): Buffer {
  const ca = parse(issuer)
  const sha1 = (b: Uint8Array): Buffer => createHash('sha1').update(b).digest()
  return seq(seq(seq(seq(seq(seq(oid('1.3.14.3.2.26'), nul),
    octets(sha1(new Uint8Array(ca.subject.toSchema().toBER()))), octets(sha1(ca.subjectPublicKeyInfo.subjectPublicKey.valueBlock.valueHexView)),
    uint(Buffer.from(parse(cert).serialNumber.valueBlock.valueHexView)))))))
}

/** Zincirin eksik sertifikalarını ve iptal bilgisini, sertifikalarda yazan kurum adreslerinden alıp `ev` içine ekler. */
export async function gather(cert: Uint8Array, pool: Uint8Array[], ev: Evidence, at: number): Promise<void> {
  let chain = chainOf(cert, [...pool, ...ev.certs])
  for (let i = 0; i < 4 && !selfSigned(chain.at(-1)!); i++) {
    const before = chain.length
    for (const url of addresses(chain.at(-1)!).issuer) {
      try { const der = toDer(await get(url, 100_000)); new X509Certificate(der); ev.certs.push(der); break } catch { /* sıradaki adres */ }
    }
    chain = chainOf(cert, [...pool, ...ev.certs])
    if (chain.length === before) break
  }
  await Promise.all(chain.slice(0, -1).map(async (c, i) => {
    const issuer = chain[i + 1]
    const known = (): boolean => certStatus(c, issuer, ev, at).state !== 'unknown'
    const from = addresses(c)
    for (const url of from.ocsp) {
      if (known()) return
      try { const r = await get(url, 100_000, ocspRequest(c, issuer)); if (ocspFact(r, c, issuer)) ev.ocsps.push(r) } catch { /* sıradaki adres */ }
    }
    for (const url of from.crl) {
      if (known()) return
      try { const r = toDer(await get(url, 20_000_000)); if (crlFact(r, c, issuer)) ev.crls.push(r) } catch { /* sıradaki adres */ }
    }
  }))
}
