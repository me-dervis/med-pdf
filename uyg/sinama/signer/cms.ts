import { call } from './ortak'
export const buildCms = async (digest: Uint8Array, k: any, tsa: string): Promise<Buffer> =>
  Buffer.from(k.card ? await call<Uint8Array>('_cardCms', k.card.lib, k.card.init, digest, k.card.slot, k.card.id, k.card.pin) : await call<Uint8Array>('_cms', digest, k.bytes, k.password, k.pool, tsa))
