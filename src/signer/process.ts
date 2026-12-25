/** İmza süreci: tek bir iş yapıp kapanır. PIN ve anahtar bellekte kalmaz, hatalı kart sürücüsü uygulamayı düşürmez. */
import type { RawSignature, RevocationMode, SignRequest } from '../shared/types'
import { certInfo, chainOf, readCertificate, SignError } from './certificate'
import { buildCms, type SigningKey } from './cms'
import { openP12 } from './p12'
import { addValidationData, signPdf } from './pdf-sign'
import { knownLibraries, listCards, Pkcs11, withCardKey } from './pkcs11'
import { chainStatus, gather, merge, noEvidence, type Evidence } from './revocation'
import { turkIntermediates, turkRoots } from './turkiye'
import { timestampSigner, trustAlso, verifyAll } from './verify'

function openLibrary(path: string): Pkcs11 {
  if (!knownLibraries().includes(path)) throw new SignError('Kart sürücüsü bulunamadı.')
  try { return new Pkcs11(path) } catch { throw new SignError('Kart sürücüsü başlatılamadı. Kart yazılımını yeniden kurmayı dene.') }
}

/** Kartların çoğunda yalnızca kişisel sertifika bulunur; üstündeki halkalar buradan tamamlanır. */
const withKnown = (pool: Uint8Array[]): Uint8Array[] => [...pool, ...turkIntermediates, ...turkRoots]

const ops: Record<string, (...a: never[]) => unknown> = {
  libraries: knownLibraries,
  certificate: readCertificate,
  cards: (path: string) => { const p = openLibrary(path); try { return listCards(p, path) } finally { p.close() } },
  fileInfo: (bytes: Uint8Array, password: string) => certInfo(openP12(bytes, password).cert),
  verify: (pdf: Uint8Array, raw: RawSignature[], mode: RevocationMode, evidence: Evidence, extra: Uint8Array[]) => { trustAlso(extra); return verifyAll(pdf, raw, mode, evidence) },
  sign: async (pdf: Uint8Array, r: SignRequest, file: Uint8Array | null) => {
    const ev = noEvidence()
    let known = false
    let cms: Buffer | undefined
    let chain: Uint8Array[] = []
    const use = async (key: SigningKey): Promise<Uint8Array> => {
      const info = certInfo(key.cert)
      if (info.problem) throw new SignError(info.problem)
      // Kuruma ulaşılamazsa imza yine atılır; iptal edildiği kesinse atılmaz.
      const pool = withKnown(key.pool)
      await gather(key.cert, pool, ev, Date.now())
      const status = chainStatus(key.cert, pool, ev, Date.now())
      if (status.state === 'revoked') throw new SignError(`Sertifika ${new Date(status.at).toLocaleDateString('tr')} tarihinde iptal edilmiş. Bu sertifikayla imza atılamaz.`)
      known = status.state === 'good'
      chain = chainOf(key.cert, [...pool, ...ev.certs]).map((c) => c.raw)
      key.pool = chain.slice(1)
      const size = 8192 + key.pool.reduce((n, c) => n + c.length, key.cert.length) + (r.tsa ? 20480 : 0)
      return signPdf(pdf, { page: r.page, rect: r.rect, image: r.image, name: info.name, reason: r.reason, certify: [1, 2, 3].includes(r.certify ?? 0) ? r.certify : 0 }, size, async (d) => (cms = await buildCms(d, key, r.tsa)))
    }
    const signed = await (async () => {
      if (r.source.kind === 'file') return use(openP12(file!, r.source.secret))
      const p = openLibrary(r.source.library)
      try { return await withCardKey(p, r.source.slot, r.source.certId, r.source.secret, use) } finally { p.close() }
    })()
    // Uzun süreli doğrulama, imza anını kanıtlayan bir zaman damgası olmadan anlam taşımaz.
    const tsa = r.tsa && known ? timestampSigner(cms!) : null
    if (!tsa) return { pdf: signed, longTerm: false }
    try {
      const pool = withKnown(tsa.pool)
      await gather(tsa.cert, pool, ev, Date.now())
      const certs = [...chain, ...chainOf(tsa.cert, [...pool, ...ev.certs]).map((c) => c.raw)]
      const pdf = await addValidationData(signed, merge({ ...ev, certs }))
      return { pdf, longTerm: chainStatus(tsa.cert, pool, ev, Date.now()).state === 'good' }
    } catch (e) { console.error('Doğrulama verisi eklenemedi:', (e as Error).message); return { pdf: signed, longTerm: false } }
  }
}

process.parentPort.once('message', async ({ data }: { data: { op: string; args: never[] } }) => {
  try { process.parentPort.postMessage({ result: await ops[data.op](...data.args) }) }
  catch (e) {
    if (!(e instanceof SignError)) console.error(e)
    process.parentPort.postMessage({ error: e instanceof SignError ? e.message : 'İmza işlemi tamamlanamadı.' })
  }
})
