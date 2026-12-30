import type { ActorSummary } from '@pletyvo/types'
import i18n from 'i18next'
import { beforeEach, describe, expect, it } from 'vitest'
import { actorName, actorPath, groupPath, personPath, signedName } from './views'

const torvald: ActorSummary = {
  id: 'p9',
  type: 'persona',
  username: 'p_abc123def456',
  handle: '@p_abc123def456@example.org',
  displayName: 'Torvald',
  verified: false,
  url: 'https://example.org/persona/p_abc123def456',
  avatar: null,
  persona: { accent: 'oak', deleted: false },
}

describe('signedName', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('is the name the actor goes by', () => {
    expect(signedName(torvald)).toBe('Torvald')
  })

  it('keeps the name of a persona deleted without what it wrote', () => {
    expect(signedName({ ...torvald, persona: { accent: 'oak', deleted: true } })).toBe('Torvald')
  })

  it('says "Deleted profile" for a persona deleted with what it wrote, whose name is gone', () => {
    expect(signedName({ ...torvald, displayName: null, persona: { accent: 'oak', deleted: true } })).toBe('Deleted profile')
  })
})

describe('actorName', () => {
  const nameless = (username: string | null, handle: string | null) => ({ displayName: null, username, handle, banned: false })

  it('is the display name when there is one', () => {
    expect(actorName({ ...nameless('@olena@b.example', '@olena@b.example'), displayName: ' Olena Koval ' })).toBe('Olena Koval')
  })

  it('is the username of a person here without a display name', () => {
    expect(actorName(nameless('bob', '@bob@example.org'))).toBe('bob')
  })

  it('is the name part of the address of a person of another server without a display name', () => {
    // Their page names them by their full address, as its username.
    expect(actorName(nameless('@olena@b.example:3111', '@olena@b.example:3111'))).toBe('olena')
    expect(actorName(nameless(null, '@olena@b.example'))).toBe('olena')
    expect(actorName(nameless('', '@olena@b.example'))).toBe('olena')
  })

  it('is "?" with no name at all', () => {
    expect(actorName(nameless(null, null))).toBe('?')
  })
})

describe('actorPath', () => {
  const group = (handle: string): ActorSummary => ({ ...torvald, type: 'group', username: 'kino', handle })

  it('opens a group here by its slug', () => {
    expect(actorPath(group('@kino@example.org'), '@olena@example.org')).toBe('/g/kino')
  })

  it('opens a group of another server by its full address, in this app', () => {
    expect(actorPath(group('@kino@b.example'), '@olena@example.org')).toBe('/g/@kino@b.example')
  })

  const person = (handle: string): ActorSummary => ({ ...torvald, type: 'person', username: 'olena', handle, persona: null })

  it('opens a person here by their username, and the viewer at /me', () => {
    expect(actorPath(person('@olena@example.org'), '@taras@example.org')).toBe('/u/olena')
    expect(actorPath(person('@olena@example.org'), '@olena@example.org')).toBe('/me')
  })

  it('opens a person of another server here, by their full address', () => {
    expect(actorPath(person('@olena@b.example'), '@olena@example.org')).toBe('/u/@olena@b.example')
    expect(actorPath(person('@olena@b.example:8443'), '@olena@example.org')).toBe('/u/@olena@b.example:8443')
  })

  it('keeps an odd name of another server in one segment of its own page', () => {
    // A name there may hold what ends a path or steps out of it.
    const odd = '@a?b#c%d/../../settings@b.example'
    expect(actorPath(person(odd), '@olena@example.org')).toBe('/u/@a%3Fb%23c%25d%2F..%2F..%2Fsettings@b.example')
    expect(actorPath(group(odd), '@olena@example.org')).toBe('/g/@a%3Fb%23c%25d%2F..%2F..%2Fsettings@b.example')
  })
})

describe('personPath and groupPath', () => {
  it('give a page here by name, and one elsewhere by its readable address', () => {
    expect(personPath('olena')).toBe('/u/olena')
    expect(personPath('@olena@b.example')).toBe('/u/@olena@b.example')
    expect(groupPath('kino')).toBe('/g/kino')
    expect(groupPath('@kino@b.example:8443')).toBe('/g/@kino@b.example:8443')
  })
})
