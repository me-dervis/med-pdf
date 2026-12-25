import { constants, createHash, verify, X509Certificate } from 'node:crypto'
import * as tls from 'node:tls'
import { Certificate, ContentInfo, SignedData, TSTInfo, type SignerInfo } from 'pkijs'
import type { RawSignature, RevocationMode, SignatureReport } from '../shared/types'
import { chainOf, commonName } from './certificate'
import { derLength } from './der'
import { chainStatus, gather, merge, noEvidence, type Evidence } from './revocation'
import { laterChange, loadPdf, readDss } from './revisions'
import { turkIntermediates, turkRoots } from './turkiye'

const HASH: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512'
}
const ID = { messageDigest: '1.2.840.113549.1.9.4', timestamp: '1.2.840.113549.1.9.16.2.14', signingTime: '1.2.840.113549.1.9.5', pss: '1.2.840.113549.1.1.10' }

interface Parsed { signed: SignedData; info: SignerInfo; cert: Buffer; pool: Buffer[]; hash: string }

function parse(der: Uint8Array): Parsed {
  const exact = new Uint8Array(der.subarray(0, derLength(der)))
  const signed = new SignedData({ schema: ContentInfo.fromBER(exact).content })
  const info = signed.signerInfos[0]
  const hash = HASH[info?.digestAlgorithm.algorithmId]
  if (!hash) throw new Error('Desteklenmeyen imza türü')
  const certs = (signed.certificates ?? []).filter((c): c is Certificate => c instanceof Certificate)
  const sid = info.sid as { issuer?: { isEqual(o: unknown): boolean }; serialNumber?: { isEqual(o: unknown): boolean }; valueBlock?: { valueHexView: Uint8Array } }
  const own = certs.find((c) => sid.issuer
    ? sid.issuer.isEqual(c.issuer) && sid.serialNumber!.isEqual(c.serialNumber)
    : c.extensions?.some((e) => e.extnID === '2.5.29.14' && Buffer.from(e.extnValue.valueBlock.valueHexView).includes(Buffer.from(sid.valueBlock!.valueHexView))))
  if (!own) throw new Error('İmza sertifikası dosyada yok')
  const raw = (c: Certificate): Buffer => Buffer.from(c.toSchema().toBER())
  return { signed, info, cert: raw(own), pool: certs.map(raw), hash }
}

type Values = { type: string; values: { valueBlock: { valueHexView: Uint8Array }; toBER(): ArrayBuffer; toDate?(): Date }[] }
const attribute = (list: { attributes: unknown[] } | undefined, id: string): Values['values'][number] | undefined =>
  (list?.attributes as Values[] | undefined)?.find((a) => a.type === id)?.values[0]

/** İçeriğin özetini ve imzanın kendisini denetler. */
function intact(p: Parsed, content: (hash: string) => Buffer): 'ok' | 'content' | 'signature' {
  const { info, cert, hash } = p
  const key = new X509Certificate(cert).publicKey
  const digest = content(hash)
  const sig = Buffer.from(info.signature.valueBlock.valueHexView)
  if (!info.signedAttrs) return 'signature' // PAdES her zaman imzalı öznitelik ister; özniteliksiz biçim desteklenmiyor
  const md = attribute(info.signedAttrs, ID.messageDigest)
  if (!md || !Buffer.from(md.valueBlock.valueHexView).equals(digest)) return 'content'
  const attrs = Buffer.from(info.signedAttrs.encodedValue)
  attrs[0] = 0x31
  const pss = info.signatureAlgorithm.algorithmId === ID.pss
  const ok = verify(hash, attrs, pss ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO } : key, sig)
  return ok ? 'ok' : 'signature'
}

/** Zaman damgasının sağlam ve tam olarak bu imzaya ait olduğunu doğrular; değilse hata verir. */
export function checkTimestamp(token: Uint8Array, signature: Uint8Array): { time: number; trusted: boolean; nonce?: Buffer } {
  const p = parse(token)
  const content = p.signed.encapContentInfo.eContent
  if (!content) throw new Error('Boş zaman damgası')
  const der = Buffer.from(content.getValue())
  const tst = TSTInfo.fromBER(new Uint8Array(der))
  const alg = HASH[tst.messageImprint.hashAlgorithm.algorithmId]
  if (!alg || !createHash(alg).update(signature).digest().equals(Buffer.from(tst.messageImprint.hashedMessage.valueBlock.valueHexView)))
    throw new Error('Zaman damgası başka bir imzaya ait')
  if (intact(p, (h) => createHash(h).update(der).digest()) !== 'ok') throw new Error('Zaman damgası bozuk')
  return { time: tst.genTime.getTime(), trusted: trustedTsa(p), nonce: tst.nonce && Buffer.from(tst.nonce.valueBlock.valueHexView) }
}

let roots: Uint8Array[] | undefined
/** Testler sahte kökü tanıtmak için kullanır. */
export const useRoots = (r: Uint8Array[] | undefined): void => { roots = r }
/** İşletim sisteminin tanıdığı kökler ile Türkiye'deki e-imza kurumlarının kökleri. */
function trustedRoots(): Uint8Array[] {
  if (!roots) {
    try { roots = (tls as unknown as { getCACertificates(t: string): string[] }).getCACertificates('system').map((p) => Buffer.from(p.replace(/-----[^-]+-----|\s/g, ''), 'base64')) }
    catch { roots = [] }
    roots.push(...turkRoots)
  }
  return roots
}
/** Kullanıcının tercihlerde tanıttığı sertifikalar. */
export const trustAlso = (extra: Uint8Array[]): void => { roots = [...trustedRoots(), ...extra] }
/** Zincir kurarken yararlanılan sertifikalar. Yalnızca kökler güven verir. */
const helpers = (): Uint8Array[] => [...trustedRoots(), ...turkIntermediates]
export function reachesRoot(cert: Uint8Array, pool: Uint8Array[]): boolean {
  const known = trustedRoots()
  const prints = new Set(known.flatMap((d) => { try { return [new X509Certificate(d).fingerprint256] } catch { return [] } }))
  return chainOf(cert, [...pool, ...helpers()]).some((c) => prints.has(c.fingerprint256))
}

/** Tanınan bir köke bağlı ve zaman damgası için verilmiş sertifika. */
function trustedTsa(p: Parsed): boolean {
  return !!new X509Certificate(p.cert).keyUsage?.includes('1.3.6.1.5.5.7.3.8') && reachesRoot(p.cert, p.pool)
}

/** PDF tarihi: D:20261224183000+03'00' */
export function pdfTime(s: string): number | null {
  const m = /^D?:?(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:([+-])(\d\d)'?(\d\d)?)?/.exec(s)
  if (!m) return null
  const n = (i: number, d: number): number => m[i] ? Number(m[i]) : d
  const off = (n(8, 0) * 60 + n(9, 0)) * (m[7] === '-' ? -1 : 1)
  return Date.UTC(n(1, 0), n(2, 1) - 1, n(3, 1), n(4, 0), n(5, 0), n(6, 0)) - off * 60_000
}

interface Examined { report: SignatureReport; signer?: Parsed; tsa?: Parsed }
const tokenOf = (p: Parsed): Uint8Array<ArrayBuffer> | null => { const t = attribute(p.info.unsignedAttrs, ID.timestamp); return t ? new Uint8Array(t.toBER()) : null }
/** İmzanın zaman damgasını veren sertifika. */
export function timestampSigner(cms: Uint8Array): { cert: Uint8Array; pool: Uint8Array[] } | null {
  const t = tokenOf(parse(cms))
  return t && parse(t)
}

/** Acrobat'ın imzanın içine koyduğu iptal bilgisi. */
function insideCms(p: Parsed): Evidence {
  const ev = noEvidence()
  ev.certs.push(...p.pool)
  type Node = { idBlock: { tagNumber: number }; valueBlock: { value: Node[] }; toBER(): ArrayBuffer }
  const a = attribute(p.info.signedAttrs, '1.2.840.113583.1.1.8') as unknown as Node | undefined
  for (const group of a?.valueBlock.value ?? []) {
    const list = group.idBlock.tagNumber === 0 ? ev.crls : group.idBlock.tagNumber === 1 ? ev.ocsps : null
    for (const item of group.valueBlock.value[0]?.valueBlock.value ?? []) list?.push(new Uint8Array(item.toBER()))
  }
  return ev
}

/** Bütün imzaları, aralarındaki değişiklikleri ve iptal durumunu denetler. `evidence` oturum boyunca biriken iptal bilgisidir. */
export async function verifyAll(pdf: Uint8Array, raws: RawSignature[], mode: RevocationMode, evidence: Evidence): Promise<{ reports: SignatureReport[]; evidence: Evidence }> {
  const all = raws.map((r) => ({ raw: r, end: r.byteRange[2] + r.byteRange[3], ...examine(pdf, r) }))
  let embedded = merge(...all.flatMap((x) => [x.signer, x.tsa].flatMap((p) => p ? [insideCms(p)] : [])), noEvidence())
  if (all.some((x) => x.report.later !== 'none')) {
    try {
      const doc = await loadPdf(pdf)
      embedded = merge(embedded, readDss(doc))
      for (const x of all) if (x.report.later !== 'none' && x.report.state === 'ok') x.report.later = await laterChange(pdf, x.end, doc)
    } catch (e) { console.error('Belge yapısı okunamadı:', (e as Error).message) }
  }
  const fetched = merge(evidence)
  const now = Date.now()
  const ask = async (p: Parsed, at: number): Promise<void> => {
    if (mode !== 'offline' && (mode === 'force' || reachesRoot(p.cert, [...p.pool, ...embedded.certs])) && chainStatus(p.cert, [...p.pool, ...helpers()], merge(embedded, fetched), at).state !== 'good')
      await gather(p.cert, [...p.pool, ...embedded.certs, ...helpers()], fetched, at)
  }
  // `strict`: ara sertifikalar da belgeden gelmeli; başka programlar bizim listemizi bilmez.
  const status = (p: Parsed, ev: Evidence, at: number, strict = false): ReturnType<typeof chainStatus> => chainStatus(p.cert, [...p.pool, ...(strict ? trustedRoots() : helpers())], ev, at)
  /** İmzanın o tarihte var olduğunu kanıtlayan, tanınan kurumlardan damgalar. */
  const stamps = all.flatMap((x) => {
    const p = x.raw.subFilter === 'ETSI.RFC3161' ? x.signer : x.tsa
    return x.report.state === 'ok' && x.report.timeSource === 'timestamp' && p ? [{ p, time: x.report.time!, end: x.end, own: x }] : []
  })
  for (const s of stamps) await ask(s.p, now)
  for (const x of all) {
    const { report: r, signer: p } = x
    if (!p || r.state !== 'ok') continue
    const covering = stamps.filter((s) => s.own === x ? p !== s.p : s.end > x.end && s.own.raw.subFilter === 'ETSI.RFC3161')
    const proof = (ev: Evidence, strict: boolean): number | null => {
      // Tek başına yeten kanıtta damganın kendi zinciri de belgedeki verilerle doğrulanabilmeli.
      const times = covering.filter((s) => { const st = status(s.p, ev, strict ? s.time : now, strict); return strict ? st.state === 'good' : st.state !== 'revoked' }).map((s) => s.time)
      return times.length ? Math.min(...times) : null
    }
    // Güvenilir damga yoksa imzacının yazdığı saate dayanılmaz: sertifikanın bugünkü durumu geçerlidir.
    const at = proof(merge(embedded, fetched), false) ?? now
    await ask(p, at)
    const s = status(p, merge(embedded, fetched), at)
    r.revocation = s.state
    r.revokedAt = s.state === 'revoked' ? s.at : null
    r.trusted ||= reachesRoot(p.cert, [...p.pool, ...embedded.certs, ...fetched.certs])
    const alone = proof(embedded, true)
    r.longTerm = r.trusted && alone !== null && status(p, embedded, alone, true).state === 'good'
  }
  return { reports: all.map((x) => x.report), evidence: fetched }
}

export const verifySignature = (pdf: Uint8Array, raw: RawSignature): SignatureReport => examine(pdf, raw).report

function examine(pdf: Uint8Array, raw: RawSignature): Examined {
  const out: SignatureReport = { state: 'unknown', detail: '', name: '', issuer: '', reason: raw.reason, certified: Math.max(0, raw.docMdp), time: pdfTime(raw.time),
    timeSource: null, later: 'other', certInDate: false, trusted: false, revocation: 'unknown', revokedAt: null, longTerm: false }
  if (out.time !== null) out.timeSource = 'signer'
  const broken = (detail: string): Examined => ({ report: { ...out, state: 'broken', detail } })

  const [a, b, c, d] = raw.byteRange
  // Kapsam dışında yalnızca imzanın kendisi kalabilir; aksi, belgeye gizli içerik eklenmesine izin verir.
  if (raw.byteRange.length !== 4 || a !== 0 || b <= 0 || c <= b || d < 0 || c + d > pdf.length || pdf[b] !== 0x3c || pdf[c - 1] !== 0x3e)
    return broken('İmzanın kapsadığı alan geçersiz.')
  const hex = Buffer.from(pdf.subarray(b + 1, c - 1)).toString('latin1').replace(/\s/g, '')
  if (!/^[0-9a-f]*$/i.test(hex) || !Buffer.from(hex, 'hex').subarray(0, raw.contents.length).equals(Buffer.from(raw.contents)))
    return broken('İmzanın kapsadığı alan geçersiz.')
  if (Buffer.from(pdf.subarray(c + d)).toString('latin1').trim() === '') out.later = 'none'

  const covered = (h: string): Buffer => createHash(h).update(pdf.subarray(0, b)).update(pdf.subarray(c, c + d)).digest()
  try {
    let tsa: Parsed | undefined
    const p = parse(raw.contents)
    const x = new X509Certificate(p.cert)
    out.name = commonName(x.subject)
    out.issuer = commonName(x.issuer)
    if (raw.subFilter === 'ETSI.RFC3161') {
      const der = Buffer.from(p.signed.encapContentInfo.eContent!.getValue())
      const tst = TSTInfo.fromBER(new Uint8Array(der))
      const alg = HASH[tst.messageImprint.hashAlgorithm.algorithmId]
      if (!alg || !covered(alg).equals(Buffer.from(tst.messageImprint.hashedMessage.valueBlock.valueHexView))) return broken('Belge damgalandıktan sonra değiştirilmiş.')
      if (intact(p, (h) => createHash(h).update(der).digest()) !== 'ok') return broken('Zaman damgası bozuk.')
      out.time = tst.genTime.getTime()
      out.timeSource = trustedTsa(p) ? 'timestamp' : 'unknown-tsa'
    } else if (raw.subFilter === 'ETSI.CAdES.detached' || raw.subFilter === 'adbe.pkcs7.detached') {
      const r = intact(p, covered)
      if (r !== 'ok') return broken(r === 'content' ? 'Belge imzalandıktan sonra değiştirilmiş.' : 'İmza bu sertifikayla eşleşmiyor.')
      const token = tokenOf(p)
      if (token) {
        try {
          const ts = checkTimestamp(token, Buffer.from(p.info.signature.valueBlock.valueHexView))
          tsa = parse(token)
          out.time = ts.time
          out.timeSource = ts.trusted ? 'timestamp' : 'unknown-tsa'
        } catch { return broken('Zaman damgası bozuk.') }
      } else {
        const t = attribute(p.info.signedAttrs, ID.signingTime)?.toDate?.()
        if (t) { out.time = t.getTime(); out.timeSource = 'signer' }
      }
    } else return { report: { ...out, detail: 'Bu imza biçimi desteklenmiyor.' } }
    const at = out.time ?? Date.now()
    out.certInDate = at >= Date.parse(x.validFrom) && at <= Date.parse(x.validTo)
    out.trusted = reachesRoot(p.cert, p.pool)
    return { report: { ...out, state: 'ok' }, signer: p, tsa }
  } catch (e) {
    console.error('İmza okunamadı', (e as Error).message)
    return { report: { ...out, detail: 'İmza verisi okunamadı.' } }
  }
}
