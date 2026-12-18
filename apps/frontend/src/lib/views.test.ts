import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '../i18n'
import { signedName, type ActorSummary } from './views'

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
