import { defineConfig } from 'vitest/config'
// Yavaş makinede (Apple işlemcide çalışan Intel paketi) çizim bir saniyeyi aşabilir; takılı kalan ekran yine yakalanır.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], testTimeout: 40_000, hookTimeout: 20_000, expect: { poll: { timeout: 10_000 } } } })
