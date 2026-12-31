import koffi from 'koffi'
import type { Card } from '../../../src/shared/types'
import { Pkcs11 as Ts } from '../../../src/signer/pkcs11'
import { callSync } from './ortak'
/** Kartı TS sürücüsü hazırlar ve kapanır; okuma ve imza Rust süreçlerinde yapılır. */
export class Pkcs11 extends Ts {
  nss: { lib: string; init: string }
  shut = false
  constructor(lib: string, args: any) {
    super(lib, args)
    const raw = Buffer.from(koffi.decode(args, 'uint8', 52) as Uint8Array)
    const text = Buffer.from(koffi.decode(raw.readBigUInt64LE(36) as any, 'uint8', 1000) as Uint8Array)
    this.nss = { lib, init: text.toString('utf8', 0, text.indexOf(0)) }
  }
  override close(): void { if (!this.shut) { this.shut = true; super.close() } }
}
export const listCards = (p: Pkcs11): Card[] => { p.close(); return callSync('_card', p.nss.lib, p.nss.init) }
export const withCardKey = async <T>(p: Pkcs11, slot: number, id: string, pin: string, use: (k: any) => Promise<T>): Promise<T> => use({ card: { ...p.nss, slot, id, pin } })
