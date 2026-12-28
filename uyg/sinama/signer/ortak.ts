/** İmza testlerini Rust motoruna yönlendirir: her çağrı, `sinama` özellikli motoru bir kez çalıştırır. */
import { spawn, spawnSync } from 'node:child_process'
import { decoder, encode } from '../../../src/shared/motor'
const exe = process.env.MEDPDF_SINAMA!
export const state: { roots: Uint8Array[] | null; extra: Uint8Array[] } = { roots: null, extra: [] }
const message = (op: string, args: unknown[]): Buffer => Buffer.concat(encode({ op, args: op.startsWith('_') ? [state.roots, Date.now(), ...args] : args }))
const read = <T>(out: Buffer): T => {
  let got: { result?: T; error?: string } = { error: 'Motor yanıt vermedi' }
  decoder((m) => { got = m })(out)
  if (got.error) throw new Error(got.error)
  return got.result as T
}
export const callSync = <T>(op: string, ...args: unknown[]): T => read<T>(spawnSync(exe, ['imza'], { input: message(op, args), maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', process.env.SINAMA_LOG ? 'inherit' : 'ignore'] }).stdout)
export const call = <T>(op: string, ...args: unknown[]): Promise<T> => new Promise((ok, no) => {
  const c = spawn(exe, ['imza'], { stdio: ['pipe', 'pipe', process.env.SINAMA_LOG ? 'inherit' : 'ignore'] })
  const all: Buffer[] = []
  c.stdout!.on('data', (b: Buffer) => all.push(b))
  c.on('error', no)
  c.on('close', () => { try { ok(read<T>(Buffer.concat(all))) } catch (e) { no(e as Error) } })
  c.stdin!.end(message(op, args))
})
