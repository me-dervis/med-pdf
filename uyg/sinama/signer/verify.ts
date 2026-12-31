import type { RawSignature, RevocationMode, SignatureReport } from '../../../src/shared/types'
import type { Evidence } from '../../../src/signer/revocation'
import { call, callSync, state } from './ortak'
export const useRoots = (r: Uint8Array[] | undefined): void => { state.roots = r ?? null; state.extra = [] }
export const trustAlso = (extra: Uint8Array[]): void => { state.extra.push(...extra) }
export const reachesRoot = (c: Uint8Array, pool: Uint8Array[]): boolean => callSync('_reaches', c, pool)
export const pdfTime = (s: string): number | null => callSync('_time', s)
export const timestampSigner = (cms: Uint8Array): { cert: Uint8Array; pool: Uint8Array[] } | null => callSync('_tsa', cms)
export const verifyAll = (pdf: Uint8Array, raws: RawSignature[], mode: RevocationMode, ev: Evidence): Promise<{ reports: SignatureReport[]; evidence: Evidence }> => call('_verify', pdf, raws, mode, ev, state.extra)
export const verifySignature = (pdf: Uint8Array, raw: RawSignature): SignatureReport => callSync<{ reports: SignatureReport[] }>('_verify', pdf, [raw], 'offline', { certs: [], ocsps: [], crls: [] }, state.extra).reports[0]
