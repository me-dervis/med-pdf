import koffi from 'koffi'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash, X509Certificate } from 'node:crypto'
import type { Card } from '../shared/types'
import { certInfo, SignError } from './certificate'
import type { SigningKey } from './cms'
import { octets, nul, oid, seq, uint } from './der'

/** Bilinen kart ve token sürücüleri. Yalnızca bu konumlardan yüklenir. */
export function knownLibraries(): string[] {
  const list: Record<string, string[]> = {
    win32: ['akisp11.dll', 'eTPKCS11.dll', 'aetpkss1.dll', 'siecap11.dll', 'idprimepkcs11.dll'].map((n) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', n))
      .concat(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'OpenSC Project', 'OpenSC', 'pkcs11', 'opensc-pkcs11.dll')),
    darwin: ['/usr/local/lib/libakisp11.dylib', '/Library/Frameworks/eToken.framework/Versions/Current/libeToken.dylib', '/usr/local/lib/libaetpkss.dylib', '/Library/OpenSC/lib/opensc-pkcs11.so'],
    linux: ['/usr/lib/libakisp11.so', '/usr/local/lib/libakisp11.so', '/usr/lib/libeTPkcs11.so', '/usr/lib/libeToken.so', '/usr/lib/libaetpkss.so', '/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so', join(homedir(), '.akis', 'libakisp11.so')]
  }
  return (list[process.platform] ?? []).filter((p) => existsSync(p))
}

const WIN = process.platform === 'win32'
const UL = koffi.sizeof('ulong')
const P = 8
const PAD = WIN ? 0 : P - UL // Windows'ta yapılar 1 bayta sıkıştırılır
const ATTR = UL + PAD + P + UL + PAD

const CKA = { CLASS: 0, TOKEN: 1, VALUE: 0x11, ID: 0x102, ALWAYS_AUTH: 0x202, KEY_TYPE: 0x100 }
const CKO = { CERT: 1, PRIVATE: 3 }
const CKM = { RSA_PKCS: 1, ECDSA: 0x1041 }
const FN = { Initialize: 0, Finalize: 1, GetSlotList: 4, GetTokenInfo: 6, OpenSession: 12, CloseSession: 13, Login: 18, Logout: 19,
  GetAttributeValue: 24, FindObjectsInit: 26, FindObjects: 27, FindObjectsFinal: 28, SignInit: 42, Sign: 43 } as const
const v = 'void *'
const u = 'ulong'
const ARGS: Record<keyof typeof FN, string[]> = {
  Initialize: [v], Finalize: [v], GetSlotList: ['uint8', v, v], GetTokenInfo: [u, v], OpenSession: [u, u, v, v, v], CloseSession: [u],
  Login: [u, u, v, u], Logout: [u], GetAttributeValue: [u, u, v, u], FindObjectsInit: [u, v, u], FindObjects: [u, v, u, v], FindObjectsFinal: [u],
  SignInit: [u, v, u], Sign: [u, v, u, v, v]
}
const PROTO = Object.fromEntries(Object.entries(ARGS).map(([n, a]) => [n, koffi.proto(u, a)]))

/** Yerel kodun okuyup yazdığı, yeri değişmeyen bellek. PIN dahil içeriği bırakılırken sıfırlanır. */
class Mem {
  readonly ptr: unknown
  constructor(readonly size: number, init?: Uint8Array) {
    this.ptr = koffi.alloc('uint8', Math.max(1, size))
    this.write(init ?? new Uint8Array(size))
  }
  write(b: Uint8Array): void { if (b.length) koffi.encode(this.ptr, 'uint8', Array.from(b), b.length) }
  read(n = this.size): Buffer { return n ? Buffer.from(koffi.decode(this.ptr, 'uint8', n) as Uint8Array) : Buffer.alloc(0) }
  ulong(): number { return Number(this.read(UL).readUIntLE(0, Math.min(UL, 6))) }
  free(): void { this.write(new Uint8Array(this.size)); koffi.free(this.ptr) }
}
const ul = (n: number): Buffer => { const b = Buffer.alloc(UL); b.writeUIntLE(n, 0, Math.min(UL, 6)); return b }

export class Pkcs11Error extends Error { constructor(public code: number) { super(`PKCS#11 0x${code.toString(16)}`) } }

export class Pkcs11 {
  private table: unknown
  /** Tutulmazsa çöp toplayıcı sürücüyü bellekten atar ve sonraki çağrı uygulamayı çökertir. */
  protected readonly lib: ReturnType<typeof koffi.load>
  constructor(path: string, initArgs: unknown = null) {
    this.lib = koffi.load(path)
    const out = new Mem(P)
    this.check(Number(this.lib.func('C_GetFunctionList', u, [v])(out.ptr)))
    this.table = koffi.decode(out.ptr, v)
    this.call('Initialize', initArgs)
  }
  private check(rv: number): void { if (rv) throw new Pkcs11Error(rv) }
  /** İşlev tablosu: CK_VERSION (2 bayt, Windows dışında 8'e hizalı), ardından işlev adresleri. */
  raw(index: number, proto: unknown, ...args: unknown[]): void {
    const fn = koffi.decode(this.table, (WIN ? 2 : P) + index * P, v)
    this.check(Number(koffi.call(fn, proto as never, ...args)))
  }
  call(name: keyof typeof FN, ...args: unknown[]): void { this.raw(FN[name], PROTO[name], ...args) }

  /** Bellekleri iş bitince, hata olsa bile bırakır. */
  private with<T>(mems: Mem[], fn: () => T): T { try { return fn() } finally { mems.forEach((m) => m.free()) } }
  template(attrs: [number, Uint8Array][]): { ptr: unknown; count: number; mems: Mem[] } {
    const values = attrs.map(([, b]) => new Mem(b.length, b))
    const t = Buffer.alloc(ATTR * attrs.length)
    attrs.forEach(([type, b], i) => {
      ul(type).copy(t, i * ATTR)
      t.writeBigUInt64LE(koffi.address(values[i].ptr), i * ATTR + UL + PAD)
      ul(b.length).copy(t, i * ATTR + UL + PAD + P)
    })
    const m = new Mem(t.length, t)
    return { ptr: m.ptr, count: attrs.length, mems: [m, ...values] }
  }

  slots(): number[] {
    const n = new Mem(UL)
    return this.with([n], () => {
      this.call('GetSlotList', 1, null, n.ptr)
      const count = n.ulong()
      if (!count) return []
      const list = new Mem(count * UL)
      return this.with([list], () => {
        this.call('GetSlotList', 1, list.ptr, n.ptr)
        const b = list.read()
        return Array.from({ length: n.ulong() }, (_, i) => b.readUIntLE(i * UL, Math.min(UL, 6)))
      })
    })
  }
  token(slot: number): { label: string; flags: number } {
    const m = new Mem(512)
    return this.with([m], () => {
      this.call('GetTokenInfo', slot, m.ptr)
      const b = m.read()
      // label[32] manufacturer[32] model[16] serial[16] flags
      return { label: b.subarray(0, 32).toString('utf8').replace(/[\0 ]+$/, ''), flags: b.readUInt32LE(96) }
    })
  }
  session<T>(slot: number, flags: number, fn: (s: number) => T): T {
    const h = new Mem(UL)
    const s = this.with([h], () => { this.call('OpenSession', slot, flags, null, null, h.ptr); return h.ulong() })
    try { return fn(s) } finally { try { this.call('CloseSession', s) } catch { /* kart çekilmiş olabilir */ } }
  }
  find(s: number, attrs: [number, Uint8Array][]): number[] {
    const t = this.template(attrs)
    this.with(t.mems, () => this.call('FindObjectsInit', s, t.ptr, t.count))
    const list = new Mem(64 * UL)
    const n = new Mem(UL)
    return this.with([list, n], () => {
      try {
        this.call('FindObjects', s, list.ptr, 64, n.ptr)
        const b = list.read()
        return Array.from({ length: n.ulong() }, (_, i) => b.readUIntLE(i * UL, Math.min(UL, 6)))
      } finally { this.call('FindObjectsFinal', s) }
    })
  }
  attribute(s: number, object: number, type: number): Buffer {
    const t = this.template([[type, Buffer.alloc(8192)]])
    return this.with(t.mems, () => {
      this.call('GetAttributeValue', s, object, t.ptr, 1)
      return t.mems[1].read(t.mems[0].read().readUInt32LE(UL + PAD + P))
    })
  }
  login(s: number, user: number, pin: string | null): void {
    const b = pin === null ? null : Buffer.from(pin, 'utf8')
    const m = new Mem(b?.length ?? 0, b ?? undefined)
    this.with([m], () => this.call('Login', s, user, b ? m.ptr : null, b?.length ?? 0))
    b?.fill(0)
  }
  sign(s: number, key: number, mechanism: number, data: Uint8Array, relogin: () => void): Buffer {
    const mech = new Mem(ATTR, ul(mechanism)) // CK_MECHANISM ile CK_ATTRIBUTE aynı düzendedir
    const input = new Mem(data.length, data)
    const out = new Mem(1024)
    const n = new Mem(UL, ul(1024))
    return this.with([mech, input, out, n], () => {
      this.call('SignInit', s, mech.ptr, key)
      relogin()
      this.call('Sign', s, input.ptr, data.length, out.ptr, n.ptr)
      return out.read(n.ulong())
    })
  }
  close(): void { try { this.call('Finalize', null) } catch { /* kapanışta önemsiz */ } }
}

const FLAG = { PINPAD: 0x100, LOW: 0x10000, LAST: 0x20000, LOCKED: 0x40000 }
const certificates = (p: Pkcs11, s: number): { id: Buffer; der: Buffer }[] =>
  p.find(s, [[CKA.CLASS, ul(CKO.CERT)], [CKA.TOKEN, Buffer.from([1])]]).flatMap((o) => {
    try { return [{ id: p.attribute(s, o, CKA.ID), der: p.attribute(s, o, CKA.VALUE) }] } catch { return [] }
  })

/** Takılı kartları ve üzerindeki imza sertifikalarını okur. PIN istemez, PIN denemesi yapmaz. */
export function listCards(p: Pkcs11, library: string): Card[] {
  return p.slots().flatMap((slot) => {
    try {
      const { label, flags } = p.token(slot)
      const certs = p.session(slot, 4, (s) => certificates(p, s)).flatMap(({ id, der }) => {
        try { return new X509Certificate(der).ca ? [] : [{ id: id.toString('hex'), ...certInfo(der) }] } catch { return [] }
      })
      return [{ library, slot, label, certs, pinpad: !!(flags & FLAG.PINPAD),
        pin: flags & FLAG.LOCKED ? 'locked' as const : flags & FLAG.LAST ? 'last' as const : flags & FLAG.LOW ? 'low' as const : 'ok' as const }]
    } catch (e) { console.error('Kart okunamadı', (e as Error).message); return [] }
  })
}

const explain = (e: unknown): never => {
  if (!(e instanceof Pkcs11Error)) throw e
  const text: Record<number, string> = {
    0xa0: 'PIN yanlış. Kart, birkaç yanlış denemeden sonra kilitlenir.', 0xa1: 'PIN geçersiz karakter içeriyor.', 0xa2: 'PIN uzunluğu hatalı.',
    0xa3: 'PIN süresi dolmuş. Kart üreticisinin uygulamasından yenile.', 0xa4: 'Kart kilitli. PUK ile açman gerekiyor.',
    0x30: 'Kart okunamadı. Çıkarıp yeniden tak.', 0x32: 'Kart çıkarıldı.', 0xe0: 'Kart takılı değil.', 0x50: 'İşlem iptal edildi.'
  }
  throw new SignError(text[e.code] ?? `Kart işlemi tamamlanamadı (hata 0x${e.code.toString(16)}).`)
}

/** ECDSA sonucunu (r||s) CMS'in beklediği DER biçimine çevirir. */
const ecDer = (b: Buffer): Buffer => seq(uint(b.subarray(0, b.length / 2)), uint(b.subarray(b.length / 2)))

/** Karttaki anahtarla `use` boyunca imza atılmasını sağlar. PIN en çok bir kez denenir. */
export async function withCardKey<T>(p: Pkcs11, slot: number, certId: string, pin: string, use: (k: SigningKey) => Promise<T>): Promise<T> {
  let session = 0
  let certs: { id: Buffer; der: Buffer }[] = []
  let key = 0
  let again = false
  const h = new Mem(UL)
  try {
    const { flags } = p.token(slot)
    if (flags & FLAG.LOCKED) throw new Pkcs11Error(0xa4)
    const secret = flags & FLAG.PINPAD ? null : pin
    p.call('OpenSession', slot, 4, null, null, h.ptr)
    session = h.ulong()
    certs = certificates(p, session)
    const own = certs.find((c) => c.id.toString('hex') === certId && !new X509Certificate(c.der).ca)
    if (!own) throw new SignError('Seçilen sertifika kartta bulunamadı. Kart değişmiş olabilir.')
    p.login(session, 1, secret)
    key = p.find(session, [[CKA.CLASS, ul(CKO.PRIVATE)], [CKA.ID, own.id]])[0]
    if (!key) throw new SignError('Bu sertifikanın özel anahtarı kartta yok.')
    try { again = p.attribute(session, key, CKA.ALWAYS_AUTH)[0] === 1 } catch { /* isteğe bağlı öznitelik */ }
    const rsa = new X509Certificate(own.der).publicKey.asymmetricKeyType === 'rsa'
    return await use({
      cert: own.der, pool: certs.map((c) => c.der),
      sign: async (data) => {
        const digest = createHash('sha256').update(data).digest()
        const relogin = (): void => { if (again) p.login(session, 2, secret) }
        try {
          return rsa ? p.sign(session, key, CKM.RSA_PKCS, seq(seq(oid('2.16.840.1.101.3.4.2.1'), nul), octets(digest)), relogin)
            : ecDer(p.sign(session, key, CKM.ECDSA, digest, relogin))
        } catch (e) { return explain(e) }
      }
    })
  } catch (e) { return explain(e) } finally {
    if (session) { try { p.call('Logout', session) } catch { /* oturum açılmamış olabilir */ } try { p.call('CloseSession', session) } catch { /* kart çekilmiş */ } }
    h.free()
  }
}
