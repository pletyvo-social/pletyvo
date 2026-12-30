import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSoundComing, leaveSound, settleSound, takeSound, useCover, useCovered, useSounding } from './playback'

describe('what plays in a chat', () => {
  let root: Root
  /** How each of two videos has the sound, and whether the thread is covered. */
  let shown: { a: string | null; b: string | null; covered: boolean }

  function Thread() {
    shown = { a: useSounding('a'), b: useSounding('b'), covered: useCovered() }
    return null
  }
  function Cover({ on }: { on: boolean }) {
    useCover(on)
    return null
  }
  const show = (...covers: boolean[]) =>
    act(() => root.render([createElement(Thread, { key: 'thread' }), ...covers.map((on, i) => createElement(Cover, { key: i, on }))]))

  beforeEach(() => {
    root = createRoot(document.createElement('div'))
    show()
  })
  afterEach(() => {
    act(() => root.unmount())
    leaveSound('a')
    leaveSound('b')
  })

  it('has sound in one video at a time, which only that one gives up', () => {
    act(() => takeSound('a'))
    expect(shown).toMatchObject({ a: 'coming', b: null })
    expect(isSoundComing()).toBe(true)
    act(() => settleSound('b'))
    expect(shown.a).toBe('coming')
    act(() => settleSound('a'))
    expect([shown.a, isSoundComing()]).toEqual(['on', false])
    // Asked for again, it goes on as it is.
    act(() => takeSound('a'))
    expect(shown.a).toBe('on')

    act(() => takeSound('b', 'on'))
    expect(shown).toMatchObject({ a: null, b: 'on' })
    act(() => leaveSound('a'))
    expect(shown.b).toBe('on')
    act(() => leaveSound('b'))
    expect(shown).toMatchObject({ a: null, b: null })
  })

  it('is covered while anything covers it', () => {
    show(false, false)
    expect(shown.covered).toBe(false)
    show(true, true)
    expect(shown.covered).toBe(true)
    show(true, false)
    expect(shown.covered).toBe(true)
    show(false)
    expect(shown.covered).toBe(false)
  })
})
