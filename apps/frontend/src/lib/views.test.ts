import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { actorPath, signedName, type ActorSummary } from './views'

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
  })
})
