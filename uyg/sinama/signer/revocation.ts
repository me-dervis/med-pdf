import type { Evidence, Status } from '../../../src/signer/revocation'
import { call, callSync } from './ortak'
export type { Evidence }
export { merge, noEvidence } from '../../../src/signer/revocation'
export const chainStatus = (c: Uint8Array, pool: Uint8Array[], ev: Evidence, at: number): Status => callSync('_status', c, pool, ev, at)
export const gather = async (c: Uint8Array, pool: Uint8Array[], ev: Evidence, at: number): Promise<void> => { Object.assign(ev, await call<Evidence>('_gather', c, pool, ev, at)) }
