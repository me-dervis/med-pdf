import { X509Certificate } from 'node:crypto'
import type { CertInfo } from '../../../src/shared/types'
import { callSync } from './ortak'
export const readCertificate = (b: Uint8Array): { der: Uint8Array; id: string; name: string; issuer: string; validTo: number } => callSync('certificate', b)
export const certInfo = (der: Uint8Array): CertInfo => callSync('_info', der)
export const chainOf = (leaf: Uint8Array, pool: Uint8Array[]): X509Certificate[] => callSync<Uint8Array[]>('_chain', leaf, pool).map((c) => new X509Certificate(c))
