import { actorName, avatarOf } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { Avatar } from './Avatar'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('the banned avatar', () => {
  it('draws the yarn ball in place of a picture or a letter', () => {
    act(() => root.render(createElement(Avatar, { initial: 'O', color: 'neutral', src: '/media/o.webp', banned: true, size: 40 })))

    expect(container.querySelector('svg')).not.toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).not.toContain('O')
  })

  it('is what avatarOf() asks for when the person is banned', () => {
    const olena: ActorSummary = {
      id: '0193a1c2-7d4e-7000-8000-000000000001',
      type: 'person',
      username: 'olena',
      handle: '@olena@pletyvo.example',
      displayName: 'Olena',
      verified: false,
      url: 'https://pletyvo.example/users/olena',
      banned: true,
      avatar: null,
      persona: null,
    }
    expect(avatarOf(olena).banned).toBe(true)
    expect(avatarOf({ ...olena, banned: undefined }).banned).toBe(false)
  })

  it("names a banned person 'Banned User', in the app's language", async () => {
    const olena = { displayName: 'Olena', username: 'olena', handle: '@olena@pletyvo.example' }
    await i18n.changeLanguage('en')
    expect(actorName({ ...olena, banned: true })).toBe('Banned User')
    expect(actorName(olena)).toBe('Olena')
    await i18n.changeLanguage('uk')
    expect(actorName({ ...olena, banned: true })).toBe('Заблокований користувач')
  })
})
