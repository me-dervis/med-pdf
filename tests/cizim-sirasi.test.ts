import { expect, test } from 'vitest'
import { draw } from '../src/renderer/draw'

test('ekrandaki sayfa önce çizilir, vazgeçilen çizim motora gitmez, hata sırayı durdurmaz', async () => {
  const sent: number[] = []
  const free: (() => void)[] = []
  Object.assign(globalThis, { window: { medpdf: { render: (_: string, page: number) => { sent.push(page); return new Promise((ok, no) => free.push(() => page === 2 ? no(new Error('x')) : ok({ page }))) } } } })
  const drawn: number[] = []
  const go = (page: number, rank: number): (() => void) => draw('a', page, 1, () => rank, () => { drawn.push(page) }, () => { drawn.push(-page) })
  go(1, 2); go(9, 2); const stop = go(3, 1); go(2, 0)
  expect(sent).toEqual([1])
  stop()
  for (let i = 0; i < 3; i++) { free[i](); await new Promise((r) => setTimeout(r)) }
  expect(sent).toEqual([1, 2, 9])
  expect(drawn).toEqual([1, -2, 9])
})
