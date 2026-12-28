import type { Evidence } from '../../../src/signer/revocation'
import { call } from './ortak'
export async function signPdf(pdf: Uint8Array, f: object, size: number, make: (d: Buffer) => Promise<Buffer>): Promise<Uint8Array> {
  const h = await call<{ out: Uint8Array; open: number; digest: Uint8Array }>('_prepare', pdf, f, size)
  const out = Buffer.from(h.out)
  const cms = await make(Buffer.from(h.digest))
  if (cms.length > size) throw new Error('sığmadı')
  out.write(cms.toString('hex'), h.open + 1, 'latin1')
  return new Uint8Array(out)
}
export const addValidationData = (pdf: Uint8Array, ev: Evidence): Promise<Uint8Array> => call('_dss', pdf, ev)
