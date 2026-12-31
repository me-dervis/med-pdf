import { utilityProcess } from 'electron'
import { join } from 'node:path'
import { Motor } from '../shared/motor'
import type { Card } from '../shared/types'

/** Kullanıcının tanıttığı sertifikalar (DER); her imza denetimine eklenir. */
export const trust: { certs: Uint8Array[] } = { certs: [] }

/** Her iş için yeni bir imza süreci açar ve iş bitince kapatır. */
export function runSigner<T>(op: string, args: unknown[] = [], timeout = 30_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const rust = process.env.MEDPDF_MOTOR?.split('|')
    const child = rust ? new Motor(rust[0], ['imza']) : utilityProcess.fork(join(import.meta.dirname, 'signer.js'), [], { serviceName: 'MED-PDF imza', stdio: 'inherit' })
    let done = false
    const finish = (fn: () => void): void => { if (done) return; done = true; clearTimeout(timer); child.kill(); fn() }
    const timer = setTimeout(() => finish(() => reject(new Error('İmza işlemi yanıt vermedi. Kartı çıkarıp yeniden tak.'))), timeout)
    child.once('message', (m: { result?: T; error?: string }) => finish(() => m.error ? reject(new Error(m.error)) : resolve(m.result as T)))
    child.once('exit', () => finish(() => reject(new Error('İmza sürücüsü beklenmedik şekilde durdu.'))))
    child.postMessage({ op, args })
  })
}

/** Sürücüler ayrı süreçlerde sorgulanır; biri takılırsa diğerlerinin kartları yine görünür. */
export async function findCards(): Promise<{ drivers: number; cards: Card[] }> {
  const libs = await runSigner<string[]>('libraries')
  const found = await Promise.allSettled(libs.map((l) => runSigner<Card[]>('cards', [l], 15_000)))
  const cards = found.flatMap((r) => r.status === 'fulfilled' ? r.value : [])
  // Aynı kartı birden çok sürücü görebilir: sertifikası okunabilen ilk kayıt yeter.
  const seen = new Set<string>()
  return { drivers: libs.length, cards: cards.filter((c) => {
    const k = c.certs.map((x) => `${x.name}|${x.issuer}|${x.validTo}`).join()
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  }) }
}
