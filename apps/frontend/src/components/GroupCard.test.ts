import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { clearSession, signedIn } from '../lib/session'
import type { GroupSummary } from '../lib/views'
import { signedInElsewhere, tokenFor } from '../test/session'
import { GroupCard } from './GroupCard'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const invitation: GroupSummary = {
  slug: 'vyshyvka',
  handle: '@vyshyvka@pletyvo.net.ua',
  name: 'Вишивка',
  description: null,
  topics: [],
  joinPolicy: 'invite',
  avatar: null,
  accent: 'sand',
  coverPattern: 'weave',
  counts: { members: 3 },
  membership: { role: 'member', status: 'invited' },
}

const answer = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status })

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  onChange.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(createElement(MemoryRouter, null, createElement(GroupCard, { group: invitation, onChange }))))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

async function decline() {
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Відхилити')!
  await act(async () => button.click())
}

describe('GroupCard: declining an invitation', () => {
  it('sends nothing, and says to reload, once another account signed in in another tab', async () => {
    const fetch = await signedInElsewhere()
    await decline()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()
    expect(container.textContent).toContain('В іншій вкладці ви увійшли в інший акаунт')
  })

  it('turns it down while the account is the same', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => answer(null, 204))
    vi.stubGlobal('fetch', fetch)

    await decline()
    expect(fetch.mock.calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      'POST /api/v1/groups/vyshyvka/leave?expect=invited',
    ])
    expect(onChange).toHaveBeenCalledWith(null)
  })
})
