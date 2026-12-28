import { callSync } from './ortak'
export const openP12 = (bytes: Uint8Array, password: string): any => ({ ...callSync<object>('_p12', bytes, password), bytes, password })
