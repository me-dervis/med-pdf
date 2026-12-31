import { call } from './ortak'
export { loadPdf } from '../../../src/signer/revisions'
export const laterChange = (pdf: Uint8Array, end: number): Promise<string> => call('_later', pdf, end)
