import { avatarColorOf } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { ActorAvatar } from './ActorAvatar'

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

const olena: ActorSummary = {
  id: '0193a1c2-7d4e-7000-8000-000000000001',
  type: 'person',
  username: 'olena',
  handle: '@olena@pletyvo.example',
  displayName: 'Olena',
  verified: false,
  url: 'https://pletyvo.example/users/olena',
  avatar: null,
  persona: null,
}
const picture = { url: '/media/o.webp', smallUrl: '/media/o-small.webp' } as ActorSummary['avatar']

function draw(actor: ActorSummary) {
  act(() => root.render(createElement(ActorAvatar, { actor, size: 40 })))
  return container.querySelector<HTMLElement>('[aria-hidden="true"]')!
}
const background = (avatar: HTMLElement) => avatar.style.getPropertyValue('--avatar-bg')

describe('ActorAvatar', () => {
  it('draws a person by the letter of their name, in the colour of their handle', () => {
    const avatar = draw(olena)

    expect(avatar.textContent).toBe('O')
    expect(background(avatar)).toBe(`var(--color-${avatarColorOf(olena.handle!)})`)
    expect(avatar.style.getPropertyValue('--avatar-size')).toBe('40px')
  })

  it('draws their small picture once they have one', () => {
    expect(draw({ ...olena, avatar: picture }).querySelector('img')?.getAttribute('src')).toBe('/media/o-small.webp')
  })

  it('draws a group square, and a person round', () => {
    expect(draw({ ...olena, type: 'group' }).className).toMatch(/square/)
    expect(draw(olena).className).not.toMatch(/square/)
  })

  it("draws a persona in its accent, with a dashed ring", () => {
    const avatar = draw({ ...olena, type: 'persona', displayName: 'Board games', persona: { accent: 'oak', deleted: false } })

    expect(avatar.textContent).toBe('B')
    expect(background(avatar)).toBe('var(--color-header-control)')
    expect(avatar.dataset.persona).toBe('true')
  })

  it('gives a deleted persona the letter of what it is called then', () => {
    const avatar = draw({ ...olena, type: 'persona', displayName: null, persona: { accent: 'oak', deleted: true } })

    expect(avatar.textContent).toBe('D')
  })

  it('draws a banned person as the banned picture, whatever picture they had', () => {
    const avatar = draw({ ...olena, avatar: picture, banned: true })

    expect(avatar.querySelector('svg')).not.toBeNull()
    expect(avatar.querySelector('img')).toBeNull()
    expect(avatar.textContent).not.toContain('O')
  })
})
