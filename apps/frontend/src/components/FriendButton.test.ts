import type { Friendship } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { FriendButton } from './FriendButton'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await i18n.changeLanguage('en')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (friendship: Friendship, banned: boolean) =>
  act(() =>
    root.render(createElement(FriendButton, { handle: '@olena@pletyvo.example', name: 'Olena', friendship, banned, onChange: () => {} })),
  )
/** The buttons shown, not those of the closed confirmation. */
const labels = () =>
  [...container.querySelectorAll('button')]
    .filter((button) => !button.closest('dialog'))
    .map((button) => button.getAttribute('aria-label') ?? button.textContent)

describe('FriendButton', () => {
  it('offers a banned person nothing to start, only what ends a tie', () => {
    render('none', true)
    expect(labels()).toEqual([])
    render('incoming', true)
    expect(labels()).toEqual(['Decline'])
    render('requested', true)
    expect(labels()).toHaveLength(1)
    render('friends', true)
    expect(labels()).toHaveLength(1)
  })

  it('offers anyone else to ask, or to accept', () => {
    render('none', false)
    expect(labels()).toEqual(['Add friend'])
    render('incoming', false)
    expect(labels()).toEqual(['Accept', 'Decline'])
  })
})
