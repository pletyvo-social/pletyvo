import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { signedInElsewhere, tokenFor } from '@pletyvo/api-client/test/session'
import type { GroupSummary } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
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
  cover: null,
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

const show = (group: GroupSummary, handler: typeof onChange | null = onChange) =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(GroupCard, { key: Math.random(), group, onChange: handler ?? undefined }))))

const press = (label: string) => act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click())

/** What `GET /groups/:slug` answers; the picture sits in `appearance`. */
const view = (fields: Record<string, unknown> = {}, members = 3) => ({
  ...invitation,
  avatar: undefined,
  rules: null,
  postPolicy: 'members',
  appearance: { accent: 'sand', coverPattern: 'weave', avatar: { smallUrl: 'a-small' }, cover: null },
  counts: { members, posts: 0 },
  permissions: { edit: false, post: true, writeAsGroup: false, moderate: false },
  createdAt: '2026-12-01T10:00:00.000Z',
  ...fields,
})

const withPicture: GroupSummary = { ...invitation, avatar: { smallUrl: 'a-small' } as GroupSummary['avatar'] }
const open: GroupSummary = { ...withPicture, joinPolicy: 'open', membership: null }

function route(routes: Record<string, () => Response>) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const answer = routes[`${init?.method ?? 'GET'} ${url}`]
    if (!answer) throw new Error(`unexpected ${init?.method} ${url}`)
    return answer()
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const cover = { smallUrl: 'c-small', url: 'c-full' } as GroupSummary['cover']

describe('GroupCard: the cover band', () => {
  const band = () => container.querySelector('[data-pattern]')!

  it('shows the cover picture over its colour, without the pattern', () => {
    show({ ...withPicture, cover })
    expect(band().getAttribute('data-pattern')).toBe('none')
    expect(band().querySelector('img')?.getAttribute('src')).toBe('c-small')
  })

  it('draws the colour and pattern when there is no picture', () => {
    show(withPicture)
    expect(band().getAttribute('data-pattern')).toBe('weave')
    expect(band().querySelector('img')).toBeNull()
  })
})

describe('GroupCard: the group as it is now', () => {
  beforeEach(() => signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 }))

  it('keeps the picture through a re-read after the membership changed', async () => {
    show(withPicture)
    route({
      'POST /api/v1/groups/vyshyvka/leave?expect=invited': () =>
        answer({ errorCode: 'MEMBERSHIP_CHANGED', message: 'changed' }, 409),
      'GET /api/v1/groups/vyshyvka': () => answer(view({ membership: { role: 'member', status: 'active' } })),
    })
    await press('Відхилити')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('a-small')
    expect(container.textContent).toContain('Ви в групі')
  })

  it('keeps the cover picture through a re-read after a join', async () => {
    show({ ...open, cover }, null)
    route({
      'POST /api/v1/groups/vyshyvka/join': () => answer({ role: 'member', status: 'active' }),
      'GET /api/v1/groups/vyshyvka': () =>
        answer(
          view(
            {
              joinPolicy: 'open',
              membership: { role: 'member', status: 'active' },
              appearance: { accent: 'sand', coverPattern: 'weave', avatar: { smallUrl: 'a-small' }, cover },
            },
            4,
          ),
        ),
    })
    await press('Вступити')
    expect(container.textContent).toContain('4 учасники')
    expect(container.querySelector('[data-pattern] img')?.getAttribute('src')).toBe('c-small')
  })

  it('shows the new member count after an open join', async () => {
    show(open, null)
    const fetch = route({
      'POST /api/v1/groups/vyshyvka/join': () => answer({ role: 'member', status: 'active' }),
      'GET /api/v1/groups/vyshyvka': () => answer(view({ joinPolicy: 'open', membership: { role: 'member', status: 'active' } }, 4)),
    })
    expect(container.textContent).toContain('3 учасники')
    await press('Вступити')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('4 учасники')
    expect(container.textContent).toContain('Ви в групі')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('a-small')
  })

  it('keeps the new membership and shows no error when the re-read fails', async () => {
    show(open, null)
    route({
      'POST /api/v1/groups/vyshyvka/join': () => answer({ role: 'member', status: 'active' }),
      'GET /api/v1/groups/vyshyvka': () => answer({ errorCode: 'INTERNAL', message: 'boom' }, 500),
    })
    await press('Вступити')
    expect(container.textContent).toContain('Ви в групі')
    expect(container.textContent).toContain('3 учасники')
    expect(container.querySelector('[role=alert]')).toBeNull()
  })

  it('reads nothing after a join when the list reloads itself through onChange', async () => {
    show(open)
    const fetch = route({ 'POST /api/v1/groups/vyshyvka/join': () => answer({ role: 'member', status: 'active' }) })
    await press('Вступити')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ role: 'member', status: 'active' })
  })

  it('reads nothing when the request to join stays pending', async () => {
    show({ ...open, joinPolicy: 'request' })
    const fetch = route({ 'POST /api/v1/groups/vyshyvka/join': () => answer({ role: 'member', status: 'pending' }) })
    await press('Попросити вступ')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('3 учасники')
  })
})
