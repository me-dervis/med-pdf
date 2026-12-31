/** Rust belge motoruyla konuşan süreç. `utilityProcess` ile aynı biçimde kullanılır. */
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'

/** Baytları iletinin ekine ayırır; JSON'da `{"$b": sıra}` kalır. */
export function encode(message: unknown): Buffer[] {
  const parts: Uint8Array[] = []
  const json = Buffer.from(JSON.stringify(message, function (this: Record<string, unknown>, k: string, v: unknown) {
    // Buffer, buraya gelmeden kendi JSON biçimine çevrilir; özgün değere bakılır.
    const own = this[k]
    return own instanceof Uint8Array ? { $b: parts.push(own) - 1 } : own instanceof ArrayBuffer ? { $b: parts.push(new Uint8Array(own)) - 1 } : v
  }))
  const head = Buffer.alloc(8 + parts.length * 8)
  head.writeUInt32LE(json.length, 0); head.writeUInt32LE(parts.length, 4)
  parts.forEach((p, i) => head.writeBigUInt64LE(BigInt(p.length), 8 + i * 8))
  return [head, json, ...parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.length))]
}
/** Parça parça gelen akıştan iletileri çıkarır. */
export function decoder(got: (message: any) => void): (chunk: Buffer) => void {
  let list: Buffer[] = []; let have = 0; let need = 8; let sizes: number[] | null = null; let json = 0
  const take = (): Buffer => {
    const all = list.length === 1 ? list[0] : Buffer.concat(list, have)
    list = all.length > need ? [all.subarray(need)] : []; have -= need
    return all.subarray(0, need)
  }
  let head = Buffer.alloc(0)
  return (chunk) => {
    list.push(chunk); have += chunk.length
    while (have >= need) {
      const b = take()
      if (!sizes && !head.length) { head = Buffer.from(b); json = b.readUInt32LE(0); need = b.readUInt32LE(4) * 8; if (need) continue; sizes = []; need = json; continue }
      if (!sizes) { sizes = Array.from({ length: b.length / 8 }, (_, i) => Number(b.readBigUInt64LE(i * 8))); need = json + sizes.reduce((a, x) => a + x, 0); continue }
      let at = json
      const parts = sizes.map((n) => { const p = new Uint8Array(b.buffer, b.byteOffset + at, n); at += n; return p })
      const text = b.toString('utf8', 0, json)
      sizes = null; head = Buffer.alloc(0); need = 8
      got(JSON.parse(text, (_, v) => v && typeof v === 'object' && typeof v.$b === 'number' ? parts[v.$b] : v))
    }
  }
}
export class Motor extends EventEmitter {
  private child
  constructor(exe: string, args: string[]) {
    super()
    this.child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    this.child.stdout.on('data', decoder((m) => this.emit('message', m)))
    // Süreç kapanırken yarım kalan yazma hatası, çıkış olayıyla zaten bildirilir.
    this.child.stdin.on('error', () => {})
    this.child.on('error', () => this.emit('exit', -1))
    this.child.on('close', (code) => this.emit('exit', code))
  }
  get pid(): number | undefined { return this.child.pid }
  postMessage(m: unknown): void { for (const b of encode(m)) this.child.stdin.write(b) }
  kill(): void { this.child.kill() }
}
