import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reloadAfterNavigation, startAppUpdates } from '../appUpdate'
import { clearSession } from '../session'
import { changeDraft, draftOf, useDraft } from './drafts'

describe('drafts', () => {
  afterEach(() => clearSession())

  it('keeps what was written to each conversation apart', () => {
    const file = new File(['x'], 'notes.pdf')
    changeDraft('a', { text: 'Hello' })
    changeDraft('b', { files: [file] })
    expect(draftOf('a')).toEqual({ text: 'Hello', files: [], preparing: 0, problem: null })
    expect(draftOf('b')).toEqual({ text: '', files: [file], preparing: 0, problem: null })
    expect(draftOf('c').text).toBe('')
  })

  it('shows one as it changes, and is not told of another', () => {
    const shown: string[] = []
    function Field() {
      shown.push(useDraft('a').text)
      return null
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Field)))
    act(() => changeDraft('a', { text: 'Hel' }))
    act(() => changeDraft('b', { text: 'Bye' }))
    act(() => changeDraft('a', { text: 'Hello' }))
    act(() => clearSession())
    act(() => root.unmount())
    expect(shown).toEqual(['', 'Hel', 'Hello', ''])
  })

  it('forgets them all when the person signs out', () => {
    changeDraft('a', { text: 'Hello' })
    clearSession()
    expect(draftOf('a').text).toBe('')
  })

  describe('while a new version of the app is ready', () => {
    const reload = vi.fn<() => void>()
    let stop: () => void
    let visibility: DocumentVisibilityState

    beforeEach(async () => {
      reload.mockClear()
      sessionStorage.clear()
      visibility = 'visible'
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
      const worker = Object.assign(new EventTarget(), { controller: {}, register: async () => ({ update: async () => {} }) })
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
      stop = startAppUpdates({ register: true, reload })
      worker.dispatchEvent(new Event('controllerchange'))
    })
    afterEach(() => {
      stop()
      Reflect.deleteProperty(navigator, 'serviceWorker')
      Reflect.deleteProperty(document, 'visibilityState')
    })
    const hide = () => {
      visibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    }

    it.each([
      ['text', { text: 'Hello' }],
      ['a file', { files: [new File(['x'], 'notes.pdf')] }],
      ['a photo still being prepared', { preparing: 1 }],
    ])('holds off its reload for %s not yet sent, in a chat no longer open', (_, draft) => {
      changeDraft('a', draft)
      reloadAfterNavigation()
      hide()
      expect(reload).not.toHaveBeenCalled()
      changeDraft('a', { text: '', files: [], preparing: 0 })
      reloadAfterNavigation()
      expect(reload).toHaveBeenCalledOnce()
    })

    it('does not hold it off for spaces alone', () => {
      changeDraft('a', { text: '  ' })
      reloadAfterNavigation()
      expect(reload).toHaveBeenCalledOnce()
    })
  })
})
