import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import type { ModeratedUser } from '../lib/moderation'
import { MyProfileContext, type MyProfile, type MyProfileStore } from '../lib/myProfile'
import { clearSession, signedIn } from '../lib/session'
import type { ActorSummary } from '../lib/views'
import { tokenFor } from '../test/session'
import { ModerationPage } from './ModerationPage'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const UNTIL = '2026-12-21T14:00:00.000Z'

const actor = (n: number, username: string, displayName: string, more: Partial<ActorSummary> = {}): ActorSummary => ({
  id: `0193a1c2-7d4e-7000-8000-00000000000${n}`,
  type: 'person',
  username,
  handle: `@${username}@pletyvo.example`,
  displayName,
  verified: false,
  url: `https://pletyvo.example/users/${username}`,
  banned: false,
  avatar: null,
  persona: null,
  ...more,
})

const person = (a: ActorSummary, more: Partial<ModeratedUser> = {}): ModeratedUser => ({
  actor: a,
  role: 'user',
  verified: a.verified,
  blockedUntil: null,
  blockReason: null,
  banned: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...more,
})

const admin = person(actor(1, 'admin', 'Admin'), { role: 'admin' })
const olena = person(actor(2, 'olena', 'Olena'), { blockedUntil: UNTIL, blockReason: 'Spam in comments' })
const taras = person(actor(3, 'taras', 'Taras', { banned: true }), { banned: true })
const ivan = person(actor(4, 'ivan', 'Ivan', { verified: true }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

let container: HTMLDivElement
let root: Root
let answers: Record<string, () => Response>
const fetch = vi.fn(async (url: string, init: RequestInit) => {
  const answer = answers[`${init.method ?? 'GET'} ${url.replace('/api/v1', '')}`]
  return answer ? answer() : json({ statusCode: 404, errorCode: 'NOT_FOUND', message: 'Not found.' }, 404)
})

beforeEach(async () => {
  await i18n.changeLanguage('en')
  signedIn({ accessToken: tokenFor(admin.actor.id), expiresIn: 900 })
  answers = { 'GET /admin/users?filter=all&limit=20': () => json({ items: [admin, olena, taras, ivan], nextCursor: null }) }
  fetch.mockClear()
  vi.stubGlobal('fetch', fetch)
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const store = { profile: { username: 'admin', handle: '@admin@pletyvo.example', admin: true } as MyProfile, save: vi.fn() }
  await act(async () =>
    root.render(
      createElement(MyProfileContext, { value: store as MyProfileStore }, createElement(MemoryRouter, null, createElement(ModerationPage))),
    ),
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

const row = (name: string) => [...container.querySelectorAll('li')].find((li) => li.querySelector('h2, strong, [data-name]')?.textContent === name)!
const press = (label: string) =>
  act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!.click())
const openActions = (name: string) => act(async () => row(name).querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click())

describe('ModerationPage', () => {
  it('lists people with their marks, a banned one under their own name', () => {
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(UNTIL))

    expect(row('Admin').textContent).toContain('Admin')
    expect(row('Olena').textContent).toContain(`Blocked until ${date}`)
    expect(row('Olena').textContent).toContain('Spam in comments')
    expect(row('Taras').textContent).toContain('Banned')
    expect(row('Taras').querySelector('svg')).not.toBeNull()
    expect(row('Ivan')).toBeDefined()
  })

  it('has no actions for an administrator', () => {
    expect(row('Admin').querySelector('button[aria-haspopup="menu"]')).toBeNull()
    expect(row('Olena').querySelector('button[aria-haspopup="menu"]')).not.toBeNull()
  })

  it('asks before a ban, then bans', async () => {
    answers['PUT /admin/users/olena/ban'] = () => json({ ...olena, blockedUntil: null, blockReason: null, banned: true })
    await openActions('Olena')
    await press('Ban…')

    expect(container.querySelector('dialog[open]')!.textContent).toContain('Ban Olena?')
    expect(fetch.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false)
    await act(async () => container.querySelector<HTMLButtonElement>('dialog[open] button:last-child')!.click())

    expect(fetch.mock.calls.map(([url, init]) => `${init.method ?? 'GET'} ${url}`)).toContain('PUT /api/v1/admin/users/olena/ban')
    expect(row('Olena').textContent).toContain('Banned')
  })

  it("shows the server's answer when an action fails", async () => {
    answers['PUT /admin/users/ivan/verified'] = () =>
      json({ statusCode: 403, errorCode: 'TARGET_IS_ADMIN', message: 'An administrator can’t be acted on here.' }, 403)
    // Ivan is verified: the menu offers to take it off. Taras isn't.
    await openActions('Taras')
    answers['PUT /admin/users/taras/verified'] = answers['PUT /admin/users/ivan/verified']
    await press('Verify')

    expect(container.querySelector('[role="alert"]')!.textContent).toContain('An administrator can’t be acted on here.')
  })

  it('drops a person from a filtered list once they no longer match it', async () => {
    answers['GET /admin/users?filter=banned&limit=20'] = () => json({ items: [taras], nextCursor: null })
    answers['DELETE /admin/users/taras/ban'] = () => json({ ...taras, banned: false, actor: { ...taras.actor, banned: false } })
    await press('Banned')
    expect(row('Taras')).toBeDefined()

    await openActions('Taras')
    await press('Lift ban')

    expect(row('Taras')).toBeUndefined()
  })

  it('takes one action at a time for a person, and shows it is under way', async () => {
    let answer: (response: Response) => void = () => {}
    answers['DELETE /admin/users/ivan/verified'] = (() =>
      new Promise<Response>((resolve) => (answer = resolve))) as unknown as () => Response
    const actionsOf = () => row('Ivan').querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!

    await openActions('Ivan')
    await press('Remove verification')

    expect(actionsOf().disabled).toBe(true)
    expect(row('Ivan').getAttribute('aria-busy')).toBe('true')
    await act(async () => answer(json({ ...ivan, verified: false, actor: { ...ivan.actor, verified: false } })))
    expect(actionsOf().disabled).toBe(false)
    expect(row('Ivan').hasAttribute('aria-busy')).toBe(false)
  })

  it('keeps a failed block in its dialog, with the answer there alone', async () => {
    answers['PUT /admin/users/ivan/block'] = () =>
      json({ statusCode: 409, errorCode: 'USER_BANNED', message: 'This person is banned. Lift the ban first.' }, 409)
    await openActions('Ivan')
    await press('Block…')
    const dialog = container.querySelector('dialog[open]')!
    const reason = dialog.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, 'Spam')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })

    await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())

    expect(container.querySelector('dialog[open]')).toBe(dialog)
    const alerts = [...container.querySelectorAll('[role="alert"]')].filter((alert) => alert.textContent)
    expect(alerts.map((alert) => dialog.contains(alert))).toEqual([true])
  })
})


describe('ModerationPage tabs', () => {
  const tab = (name: string) => [...container.querySelectorAll('nav a')].find((a) => a.textContent === name)!

  it('marks People as the open tab', () => {
    expect(tab('People').getAttribute('aria-current')).toBe('page')
    expect(tab('People').getAttribute('href')).toBe('/moderation')
    expect(tab('Federations').getAttribute('aria-current')).toBeNull()
    expect(tab('Federations').getAttribute('href')).toBe('/moderation/federations')
  })

  it('shows the blocked servers on Federations, and reads no people there', async () => {
    answers['GET /admin/federation/blocks?limit=20'] = () =>
      json({ items: [{ domain: 'ru', unicodeDomain: 'ru', createdAt: '2026-12-22T10:00:00.000Z' }], nextCursor: null })
    fetch.mockClear()
    const store = { profile: { username: 'admin', handle: '@admin@pletyvo.example', admin: true } as MyProfile, save: vi.fn() }
    await act(async () =>
      root.render(
        createElement(
          MyProfileContext,
          { value: store as MyProfileStore },
          createElement(MemoryRouter, null, createElement(ModerationPage, { tab: 'federations' })),
        ),
      ),
    )
    expect(tab('Federations').getAttribute('aria-current')).toBe('page')
    expect(container.textContent).toContain('ru')
    const asked = fetch.mock.calls.map(([url]) => url)
    expect(asked.some((url) => url.includes('/admin/users'))).toBe(false)
    expect(asked.some((url) => url.includes('/admin/federation/blocks'))).toBe(true)
  })
})
