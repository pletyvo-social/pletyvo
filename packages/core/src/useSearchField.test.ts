import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SearchTab } from './search'
import { useSearchField } from './useSearchField'

let root: Root
let field: ReturnType<typeof useSearchField>
let goTo: (q: string) => void
const shown = vi.fn()

const start = (first = '') =>
  act(() =>
    root.render(
      createElement(() => {
        const [at, setAt] = useState<{ q: string; tab: SearchTab }>({ q: first, tab: 'all' })
        goTo = (q) => setAt({ q, tab: 'all' })
        field = useSearchField(at.q, at.tab, (q, tab) => {
          shown(q, tab)
          setAt({ q, tab })
        })
        return null
      }),
    ),
  )
const type = (text: string) => act(() => field.setText(text))
const pause = (ms = 350) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  shown.mockReset()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

it('looks for names and words once typing pauses, and keeps a space typed before that', async () => {
  start()
  type('кі')
  await pause(300)
  type('кіно ')
  await pause(300)
  expect(shown).not.toHaveBeenCalled()
  await pause(50)
  expect(shown.mock.calls).toEqual([['кіно', 'all']])
  expect(field.text).toBe('кіно ')
  await pause()
  expect(shown).toHaveBeenCalledOnce()
})

it('asks another server for an address only when told to', async () => {
  start('olena')
  type('@olena@b.example')
  expect(field.pending).toBe('@olena@b.example')
  await pause(5000)
  expect(shown).not.toHaveBeenCalled()
  act(() => field.submit())
  expect(shown).toHaveBeenCalledWith('@olena@b.example', 'all')
  expect(field.address).toEqual({ name: 'olena', host: 'b.example' })
  expect(field.pending).toBeNull()
})

it('shows what another place looks for', () => {
  start('olena')
  type('ole')
  act(() => goTo('taras'))
  expect(field.text).toBe('taras')
})
