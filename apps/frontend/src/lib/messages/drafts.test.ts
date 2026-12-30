import { clearSession } from '@pletyvo/api-client/session'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { somethingUnsaved } from '../unsaved'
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

  it.each([
    ['text', { text: 'Hello' }],
    ['a file', { files: [new File(['x'], 'notes.pdf')] }],
    ['a photo still being prepared', { preparing: 1 }],
  ])('would be lost with the app: %s not yet sent', (_, draft) => {
    changeDraft('a', draft)
    expect(somethingUnsaved()).toBe(true)
    changeDraft('a', { text: '', files: [], preparing: 0 })
    expect(somethingUnsaved()).toBe(false)
  })

  it('is nothing to lose with spaces alone', () => {
    changeDraft('a', { text: '  ' })
    expect(somethingUnsaved()).toBe(false)
  })
})
