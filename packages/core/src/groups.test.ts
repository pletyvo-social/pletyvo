import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approveMember, cleanSlug, inviteMember, isValidTopic, normalizeTopic, SLUG_PATTERN, suggestSlug } from './groups'

describe('suggestSlug', () => {
  it('writes a Ukrainian name in Latin letters', () => {
    expect(suggestSlug('Кіноклуб на Подолі')).toBe('kinoklub_na_podoli')
    expect(suggestSlug('Щоденник Юлії')).toBe('shchodennyk_iulii')
    expect(suggestSlug('Підземелля по суботах')).toBe('pidzemellia_po_subotakh')
  })

  it('keeps Latin letters and digits, joins the rest with one underscore', () => {
    expect(suggestSlug('  DnD — Kyiv 2026!  ')).toBe('dnd_kyiv_2026')
    expect(suggestSlug('Café Crème')).toBe('cafe_creme')
    expect(suggestSlug('Мʼята')).toBe('miata')
  })

  it('stays within the slug length and never ends with an underscore', () => {
    const slug = suggestSlug('Велика спільнота любителів настільних ігор міста Києва')
    expect(slug.length).toBeLessThanOrEqual(30)
    expect(slug).toMatch(SLUG_PATTERN)
    expect(slug.endsWith('_')).toBe(false)
  })

  it('gives nothing for a name with no letters or digits it can use', () => {
    expect(suggestSlug('🙂🙂')).toBe('')
  })
})

describe('cleanSlug', () => {
  it('lower-cases, turns spaces and dashes into underscores and drops the rest', () => {
    expect(cleanSlug('Kino Podil-2')).toBe('kino_podil_2')
    expect(cleanSlug('кіно')).toBe('')
    expect(cleanSlug('a'.repeat(40))).toHaveLength(30)
  })
})

describe('topics', () => {
  it('normalizes like the backend', () => {
    expect(normalizeTopic('  #Київ ')).toBe('київ')
  })

  it('takes letters of any script, digits, _ and -', () => {
    expect(isValidTopic('кіно')).toBe(true)
    expect(isValidTopic('sci-fi')).toBe(true)
    expect(isValidTopic('-kino')).toBe(false)
    expect(isValidTopic('два слова')).toBe(false)
    expect(isValidTopic('a'.repeat(31))).toBe(false)
  })
})

describe('inviting and approving', () => {
  const member = { actor: { id: 'a' }, role: 'member', status: 'invited', joinedAt: null }

  function server() {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(member)))
    vi.stubGlobal('fetch', fetch)
    return () => fetch.mock.calls.map(([url, init]) => ({ url, method: init.method, body: init.body }))
  }

  afterEach(() => {
    clearSession()
    vi.unstubAllGlobals()
  })

  it('invites by handle, as the backend takes it', async () => {
    const sent = server()
    await inviteMember('kyiv_cats', '@olena@b.example')
    expect(sent()).toEqual([
      { url: '/api/v1/groups/kyiv_cats/invitations', method: 'POST', body: JSON.stringify({ handle: '@olena@b.example' }) },
    ])
  })

  it('approves a request by making the membership active', async () => {
    const sent = server()
    await approveMember('kyiv_cats', 'olena')
    expect(sent()).toEqual([
      { url: '/api/v1/groups/kyiv_cats/members/olena', method: 'PATCH', body: JSON.stringify({ status: 'active' }) },
    ])
  })
})
