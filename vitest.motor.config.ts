import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
/** İmza testlerini Rust motoruyla çalıştırır. `MEDPDF_SINAMA`: `--features sinama` ile derlenmiş motor. */
export default defineConfig({
  plugins: [{ name: 'motor', enforce: 'pre', resolveId: (id, from) => { const m = /^\.\.\/src\/signer\/([\w-]+)$/.exec(id); return m && from?.replaceAll('\\', '/').includes('/tests/') ? join(import.meta.dirname, 'uyg/sinama/signer', `${m[1]}.ts`) : null } }],
  test: { include: ['tests/{imza,iptal,turkiye,kart}.test.ts'], testTimeout: 60_000, hookTimeout: 20_000 }
})
