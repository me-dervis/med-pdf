import { createHash, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { chainOf } from '../src/signer/certificate'
import data from '../src/signer/turk-kokleri.json'
import { turkIntermediates, turkRoots } from '../src/signer/turkiye'
import { reachesRoot, useRoots } from '../src/signer/verify'

const roots = [...data.kokler, ...data.maliMuhurKokleri]
const subs = [...data.altKokler, ...data.maliMuhurAltKokleri]
const print = (d: Uint8Array): string => createHash('sha256').update(d).digest('hex')

test('Türk kökleri: parmak izleri tutar, hepsi kendini imzalamış kuruluş sertifikası', () => {
  expect(data.kokler).toHaveLength(27)
  expect(data.maliMuhurKokleri).toHaveLength(2)
  expect(new Set(roots.map((k) => k.sha256)).size).toBe(29)
  roots.forEach((k, i) => {
    const c = new X509Certificate(turkRoots[i])
    expect(print(turkRoots[i]), k.ad).toBe(k.sha256)
    expect(c.ca && c.checkIssued(c) && c.verify(c.publicKey), k.ad).toBe(true)
    expect(['kurum', 'arsiv']).toContain(k.teyit)
  })
  // BTK listesindeki her kurumun, süresi dolmamış en az bir kökü (EGM, Kamu SM'nin altındadır)
  const live = data.kokler.filter((k) => k.bitis > '2026-12-24').map((k) => k.ad).join('\n')
  for (const n of ['E-GÜVEN', 'Kamu SM', 'TÜRKTRUST', 'E-Tugra', 'Eimzatr', 'AYYILDIZ', 'ArkSigner']) expect(live).toContain(n)
})

test('alt kökler yalnızca tanınan köklere bağlanır ve kendileri kök sayılmaz', () => {
  const prints = new Set(roots.map((k) => k.sha256))
  subs.forEach((k, i) => {
    expect(print(turkIntermediates[i]), k.ad).toBe(k.sha256)
    expect(prints.has(k.sha256)).toBe(false)
    expect(prints.has(print(chainOf(turkIntermediates[i], turkRoots).at(-1)!.raw)), k.ad).toBe(true)
  })
})

test('doğrulama Türk köklerini tanır; imzada ara sertifika olmasa da zinciri kurar', () => {
  for (const c of [...turkIntermediates, ...turkRoots]) expect(reachesRoot(c, [])).toBe(true)
  expect(reachesRoot(new X509Certificate(readFileSync('tests/sahte-sertifika/uzun.pem')).raw, [])).toBe(false)
  // Güveni sağlayan alt kök değil köktür: kökler çıkarılınca hiçbiri tanınmaz.
  useRoots([])
  try { for (const c of turkIntermediates) expect(reachesRoot(c, turkRoots)).toBe(false) } finally { useRoots(undefined) }
})
