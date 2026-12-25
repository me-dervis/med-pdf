import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'dark' | 'light' | 'system'
const KEY = 'tema'
const ORDER: ThemeChoice[] = ['dark', 'light', 'system']
export const THEME_NAMES: Record<ThemeChoice, string> = { dark: 'Koyu', light: 'Açık', system: 'Sistem' }

const os = window.matchMedia('(prefers-color-scheme: light)')
const listeners = new Set<() => void>()
const saved = localStorage.getItem(KEY) as ThemeChoice | null
let choice: ThemeChoice = saved && ORDER.includes(saved) ? saved : 'dark'

function apply(): void {
  const shown = choice === 'system' ? (os.matches ? 'light' : 'dark') : choice
  document.documentElement.dataset.theme = shown
  void window.medpdf.setTheme(shown)
}
/** İlk çizimden önce çağrılır; açılışta yanlış tema görünmez. */
export function startTheme(): void { apply(); os.addEventListener('change', apply) }

export const nextTheme = (): void => setTheme(ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length])
export function setTheme(next: ThemeChoice): void {
  choice = next
  localStorage.setItem(KEY, choice)
  apply()
  listeners.forEach((f) => f())
}
export const useTheme = (): ThemeChoice => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f) }, () => choice)
