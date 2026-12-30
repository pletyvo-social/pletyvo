import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import type { BlockedDomain } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ModerationFederations } from './ModerationFederations'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ADMIN = '0193a1c2-7d4e-7000-8000-000000000009'
const LIST = 'GET /admin/federation/blocks?limit=20'

const rule = (domain: string, unicodeDomain = domain): BlockedDomain => ({
  domain,
  unicodeDomain,
  createdAt: '2026-12-22T10:00:00.000Z',
})
const ru = rule('ru')
const rf = rule('xn--p1ai', 'рф')

const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status })

let container: HTMLDivElement
let root: Root
let answers: Record<string, () => Response>
const fetch = vi.fn(async (url: string, init: RequestInit) => {
  const answer = answers[`${init.method ?? 'GET'} ${url.replace('/api/v1', '')}`]
  return answer ? answer() : json({ statusCode: 404, errorCode: 'NOT_FOUND', message: 'Not found.' }, 404)
})

async function render(items: BlockedDomain[]) {
  answers = { [LIST]: () => json({ items, nextCursor: null }) }
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(ModerationFederations))))
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  signedIn({ accessToken: tokenFor(ADMIN), expiresIn: 900 })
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
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearSession()
  vi.unstubAllGlobals()
})

const rows = () => [...container.querySelectorAll('li')]
const row = (name: string) => rows().find((li) => li.querySelector('strong')?.textContent === name)
const field = () => container.querySelector<HTMLInputElement>('input')!
const type = (value: string) =>
  act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const submit = () => act(async () => container.querySelector('form')!.requestSubmit())
const requests = () => fetch.mock.calls.map(([url, init]) => `${init.method ?? 'GET'} ${url.replace('/api/v1', '')}`)

describe('ModerationFederations', () => {
  it('lists the rules, the punycode beside a Unicode name', async () => {
    await render([ru, rf])
    expect(row('рф')!.textContent).toContain('xn--p1ai')
    expect(row('ru')!.textContent).not.toContain('xn--')
  })

  it('says when no server is blocked', async () => {
    await render([])
    expect(container.textContent).toContain('No server is blocked.')
  })

  it('blocks what is typed, then shows the rule and empties the field', async () => {
    await render([ru])
    answers['PUT /admin/federation/blocks/someserver.ru'] = () => json(rule('someserver.ru'))
    answers[LIST] = () => json({ items: [ru, rule('someserver.ru')], nextCursor: null })
    await type(' someserver.ru ')
    await submit()
    expect(requests()).toContain('PUT /admin/federation/blocks/someserver.ru')
    expect(row('someserver.ru')).toBeDefined()
    expect(field().value).toBe('')
  })

  it("shows the server's answer when a block is refused, and keeps what was typed", async () => {
    await render([ru])
    answers['PUT /admin/federation/blocks/localhost'] = () =>
      json({ statusCode: 400, errorCode: 'FEDERATION_DOMAIN_OWN', message: "This server's own address can't be blocked." }, 400)
    await type('localhost')
    await submit()
    expect(container.textContent).toContain("This server's own address can't be blocked.")
    expect(field().value).toBe('localhost')
  })

  it("takes the server's refusal away once the domain is changed", async () => {
    await render([ru])
    answers['PUT /admin/federation/blocks/localhost'] = () =>
      json({ statusCode: 400, errorCode: 'FEDERATION_DOMAIN_OWN', message: "This server's own address can't be blocked." }, 400)
    await type('localhost')
    await submit()
    expect(container.textContent).toContain("This server's own address can't be blocked.")
    await type('localhos')
    expect(container.textContent).not.toContain("This server's own address can't be blocked.")
  })

  it('keeps a domain typed while the one before was being blocked', async () => {
    await render([ru])
    let answer!: (response: Response) => void
    answers['PUT /admin/federation/blocks/a.example'] = () => new Promise<Response>((resolve) => (answer = resolve)) as never
    answers[LIST] = () => json({ items: [ru, rule('a.example')], nextCursor: null })
    await type('a.example')
    const sent = submit()
    await type('b.example')
    await act(async () => answer(json(rule('a.example'))))
    await sent
    expect(field().value).toBe('b.example')
  })

  it('takes an unblocked rule off the list read again meanwhile', async () => {
    await render([ru, rf])
    let deleted!: (response: Response) => void
    answers['DELETE /admin/federation/blocks/ru'] = () => new Promise<Response>((resolve) => (deleted = resolve)) as never
    await act(async () => [...row('ru')!.querySelectorAll('button')].find((b) => b.textContent === 'Unblock')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('dialog[open] button:last-child')!.click())
    // A block made meanwhile reads the list again, ru still in it.
    answers['PUT /admin/federation/blocks/a.example'] = () => json(rule('a.example'))
    answers[LIST] = () => json({ items: [rule('a.example'), ru, rf], nextCursor: null })
    await type('a.example')
    await submit()
    expect(row('a.example')).toBeDefined()
    await act(async () => deleted(json(null, 204)))
    expect(row('ru')).toBeUndefined()
    expect(row('рф')).toBeDefined()
  })

  it('asks before unblocking, then unblocks', async () => {
    await render([ru, rf])
    answers['DELETE /admin/federation/blocks/ru'] = () => json(null, 204)
    const unblock = () =>
      act(async () => [...row('ru')!.querySelectorAll('button')].find((b) => b.textContent === 'Unblock')!.click())

    await unblock()
    expect(container.querySelector('dialog[open]')!.textContent).toContain('Unblock ru?')
    await act(async () => container.querySelector<HTMLButtonElement>('dialog[open] button:first-child')!.click())
    expect(requests()).not.toContain('DELETE /admin/federation/blocks/ru')
    expect(row('ru')).toBeDefined()

    await unblock()
    await act(async () => container.querySelector<HTMLButtonElement>('dialog[open] button:last-child')!.click())
    expect(requests()).toContain('DELETE /admin/federation/blocks/ru')
    expect(row('ru')).toBeUndefined()
    expect(row('рф')).toBeDefined()
  })
})
