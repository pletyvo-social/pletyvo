import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import type { GroupView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { GroupSettingsMembers } from './GroupSettingsMembers'

vi.mock('@pletyvo/core/myProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@pletyvo/core/myProfile')>()),
  useMyProfile: () => ({ profile: { handle: '@me@pletyvo.test' } }),
}))

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const group: GroupView = {
  id: 'group-actor',
  slug: 'kino',
  handle: '@kino@pletyvo.test',
  url: 'https://pletyvo.test/groups/kino',
  name: 'Кіноклуб',
  description: null,
  rules: null,
  topics: [],
  joinPolicy: 'open',
  postPolicy: 'members',
  personasAllowed: false,
  membersWriteAsGroup: false,
  membersHidden: false,
  hiddenFromSearch: false,
  appearance: { accent: 'sand', coverPattern: 'weave', avatar: null, cover: null },
  counts: { members: 1, posts: 0 },
  membership: { role: 'owner', status: 'active' },
  permissions: { edit: true, post: true, writeAsGroup: true, moderate: true, seeMembers: true },
  createdAt: '2026-12-01T00:00:00.000Z',
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** Types into a field the way the browser does, so React sees the change. */
function type(field: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

let container: HTMLDivElement
let root: Root

/** Shows the tab, the lists answering as `pending` says for requests and empty otherwise. */
async function show(pending: () => Response, invite?: () => Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.endsWith('/invitations') && invite) return invite()
      if (url.includes('status=pending')) return pending()
      return answer({ items: [], nextCursor: null })
    }),
  )
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(GroupSettingsMembers, { group }))))
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

describe('GroupSettingsMembers: requests of an open group', () => {
  it('hides them when there are none', async () => {
    await show(() => answer({ items: [], nextCursor: null }))
    expect(container.textContent).not.toContain('Requests to join')
  })

  it('keeps them while more are to come', async () => {
    await show(() => answer({ items: [], nextCursor: 'next' }))
    expect(container.textContent).toContain('Requests to join')
  })

  it('shows them when they could not be read, to try again', async () => {
    await show(() => answer({ statusCode: 500, errorCode: 'INTERNAL_SERVER_ERROR', message: 'No' }, 500))
    expect(container.textContent).toContain('Requests to join')
  })
})

describe('GroupSettingsMembers: inviting', () => {
  it('keeps an address typed while the one before it is invited', async () => {
    let invited!: (response: Response) => void
    const member = {
      id: 'm-olena',
      actor: { id: 'a1', type: 'person', username: 'olena', handle: '@olena@pletyvo.test', displayName: null, url: '', avatar: null },
      role: 'member',
      status: 'invited',
      joinedAt: null,
    }
    await show(
      () => answer({ items: [], nextCursor: null }),
      () => new Promise<Response>((resolve) => (invited = resolve)),
    )
    const field = container.querySelector<HTMLInputElement>('input[name="invite"]')!
    type(field, 'olena')
    await act(async () => field.form!.requestSubmit())
    type(field, 'taras')
    await act(async () => invited(answer(member, 201)))
    expect(field.value).toBe('taras')
  })
})

describe('GroupSettingsMembers: a request refused, then made again', () => {
  it('shows the new request of someone whose earlier one was refused here', async () => {
    const request = (id: string) => ({
      id,
      actor: {
        id: 'a2',
        type: 'person',
        username: 'petro',
        handle: '@petro@pletyvo.test',
        displayName: null,
        url: '',
        avatar: null,
      },
      role: 'member',
      status: 'pending',
      joinedAt: null,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') return new Response(null, { status: 204 })
        if (url.includes('status=pending') && url.includes('cursor=')) return answer({ items: [request('m2')], nextCursor: null })
        if (url.includes('status=pending')) return answer({ items: [request('m1')], nextCursor: 'next' })
        return answer({ items: [], nextCursor: null })
      }),
    )
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(GroupSettingsMembers, { group }))))
    const press = (label: string) =>
      act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
    await press('Refuse')
    expect(container.textContent).not.toContain('@petro@pletyvo.test')
    await press('Show more')
    expect(container.textContent).toContain('@petro@pletyvo.test')
  })
})

describe('GroupSettingsMembers: changes made here', () => {
  const person = (name: string, status: 'active' | 'pending', role = 'member') => ({
    id: `m-${name}-${status}`,
    actor: { id: name, type: 'person', username: name, handle: `@${name}@pletyvo.test`, displayName: null, url: '', avatar: null },
    role,
    status,
    joinedAt: status === 'active' ? '2026-12-01T00:00:00.000Z' : null,
  })
  const handles = () => [...(container.textContent ?? '').matchAll(/@\w+@pletyvo\.test/g)].map(([handle]) => handle.split('@')[1])
  const press = (label: string, at = 0) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].filter((b) => b.textContent === label)[at].click(),
    )
  let more: string[]

  /** `refuse`: whose change the server turns down, since someone else was first. */
  async function open(lists: Record<string, () => unknown>, refuse?: string) {
    more = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH' && refuse && url.includes(refuse)) {
          return answer({ statusCode: 409, errorCode: 'MEMBERSHIP_CHANGED', message: 'Changed' }, 409)
        }
        if (init?.method === 'PATCH') {
          const { role = 'member' } = JSON.parse(init.body as string) as { role?: string }
          return answer(person(/members\/(?:%40)?([a-z]+)/.exec(url)![1], 'active', role))
        }
        if (url.includes('cursor=')) more.push(url)
        const list = Object.entries(lists).find(([part]) => url.includes(part))
        return answer(list ? await list[1]() : { items: [], nextCursor: null })
      }),
    )
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(GroupSettingsMembers, { group }))))
  }

  it('shows someone approved while the members load on top of them, once', async () => {
    let load!: (page: unknown) => void
    await open({
      'status=pending': () => ({ items: [person('petro', 'pending')], nextCursor: null }),
      'status=active': () => new Promise((resolve) => (load = resolve)),
    })
    await press('Approve')
    // Read before the approval.
    await act(async () => load({ items: [person('olena', 'active', 'owner'), person('taras', 'active')], nextCursor: null }))
    expect(handles()).toEqual(['petro', 'olena', 'taras'])
  })

  it('forgets them when someone else was first, and shows the lists as they are now', async () => {
    await open(
      {
        'status=pending': () => ({ items: [person('petro', 'pending'), person('ivan', 'pending')], nextCursor: null }),
        'status=active': () => ({ items: [person('taras', 'active')], nextCursor: null }),
      },
      'ivan',
    )
    await press('Approve')
    expect(handles()).toEqual(['ivan', 'petro', 'taras'])
    await press('Approve')
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    expect(handles()).toEqual(['petro', 'ivan', 'taras'])
  })

  it('keeps a role given here when the next page comes, and asks for a failed page again', async () => {
    let next: () => unknown = () => {
      throw new TypeError('lost')
    }
    await open({
      'cursor=c1': () => next(),
      'status=active': () => ({ items: [person('taras', 'active')], nextCursor: 'c1' }),
    })
    await press('Role')
    await press('Make a moderator')
    expect(container.textContent).toContain(i18n.t('groupList.role.moderator'))
    await press('Show more')
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
    next = () => ({ items: [person('ivan', 'active')], nextCursor: null })
    await press('Show more')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(handles()).toEqual(['taras', 'ivan'])
    expect(container.textContent).toContain(i18n.t('groupList.role.moderator'))
    expect(more).toHaveLength(2)
  })
})

describe('GroupSettingsMembers: roles', () => {
  const member = (handle: string, role = 'member') => ({
    id: `m-${handle}`,
    actor: { id: handle, type: 'person', username: 'taras', handle, displayName: 'Taras', url: '', avatar: null },
    role,
    status: 'active',
    joinedAt: '2026-12-01T00:00:00.000Z',
  })
  let sent: { url: string; body: unknown }[]
  // jsdom has no modal dialogs.
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
  })
  async function showMember(m: ReturnType<typeof member>, view: GroupView = group) {
    sent = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const body = JSON.parse(init.body as string) as { role: string }
          sent.push({ url, body })
          return answer({ ...m, ...body })
        }
        return answer({ items: url.includes('status=active') ? [m] : [], nextCursor: null })
      }),
    )
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(GroupSettingsMembers, { group: view }))))
  }
  const labels = () => [...container.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((b) => b.textContent === label)!.click(),
    )

  it('gives a role to someone of another server by their whole address, at once', async () => {
    await showMember(member('@taras@b.example'))
    await press('Role')
    expect(labels()).toEqual(['Make a moderator', 'Make an admin', 'Make an owner'])
    await press('Make a moderator')
    expect(sent).toEqual([
      { url: expect.stringContaining(encodeURIComponent('@taras@b.example')), body: { role: 'moderator' } },
    ])
    expect(container.textContent).toContain('moderator')
  })

  it('asks before making an owner, and warns of one on another server than the group', async () => {
    await showMember(member('@taras@b.example'))
    await press('Role')
    await press('Make an owner')
    expect(sent).toEqual([])
    expect(container.querySelector('dialog')!.textContent).toContain('b.example')
    await act(async () => container.querySelector<HTMLButtonElement>('dialog button:last-of-type')!.click())
    expect(sent.map((s) => s.body)).toEqual([{ role: 'owner' }])
  })

  it('warns of nothing for an owner on the group’s own server', async () => {
    await showMember(member('@taras@pletyvo.test'))
    await press('Role')
    await press('Make an owner')
    expect(container.querySelector('dialog')!.textContent).not.toContain('Whoever runs that server')
  })

  it('lets an admin give roles below their own, and a moderator none', async () => {
    const as = (role: 'admin' | 'moderator'): GroupView => ({ ...group, membership: { role, status: 'active' } })
    await showMember(member('@taras@b.example'), as('admin'))
    await press('Role')
    expect(labels()).toEqual(['Make a moderator'])
    act(() => root.unmount())
    root = createRoot(container)
    await showMember(member('@taras@b.example'), as('moderator'))
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Role')
  })
})
