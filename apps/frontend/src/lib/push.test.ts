import { describe, expect, it } from 'vitest'
import { applicationServerKey, laterAnswer, type PromptCheck, shouldPrompt } from './push'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 12)

const check = (over: Partial<PromptCheck> = {}): PromptCheck => ({
  publicKey: 'BPFU',
  supported: true,
  permission: 'default',
  iosTab: false,
  installOfferOpen: false,
  saved: null,
  now: NOW,
  ...over,
})

describe('shouldPrompt', () => {
  it('offers notifications once everything allows it', () => {
    expect(shouldPrompt(check())).toBe(true)
  })

  it("doesn't offer what can't work or was settled", () => {
    expect(shouldPrompt(check({ publicKey: null })), 'push off on the server').toBe(false)
    expect(shouldPrompt(check({ supported: false })), 'no Push API').toBe(false)
    expect(shouldPrompt(check({ permission: 'granted' })), 'already allowed').toBe(false)
    expect(shouldPrompt(check({ permission: 'denied' })), 'blocked').toBe(false)
    expect(shouldPrompt(check({ iosTab: true })), 'a Safari tab on iPhone').toBe(false)
    expect(shouldPrompt(check({ installOfferOpen: true })), 'the install offer comes first').toBe(false)
    expect(shouldPrompt(check({ saved: { answer: 'enabled', at: NOW - 400 * DAY, laters: 0 } }))).toBe(false)
    expect(shouldPrompt(check({ saved: { answer: 'denied', at: NOW - 400 * DAY, laters: 0 } }))).toBe(false)
  })

  it('asks again 30 days after one "Not now", never after a second', () => {
    const once = laterAnswer(null, NOW - 29 * DAY)
    expect(shouldPrompt(check({ saved: once }))).toBe(false)
    expect(shouldPrompt(check({ saved: laterAnswer(null, NOW - 31 * DAY) }))).toBe(true)
    const twice = laterAnswer(laterAnswer(null, NOW - 400 * DAY), NOW - 200 * DAY)
    expect(twice.laters).toBe(2)
    expect(shouldPrompt(check({ saved: twice }))).toBe(false)
  })
})

describe('applicationServerKey', () => {
  it('decodes the base64url public key to its 65 bytes', () => {
    const key = applicationServerKey(
      'BPFUBKQ0H9-ph7CxLe2K0hLna9i9CkJzzvOL1G0tGK_24oDp_3PuFnX3aNo5RgdePLDhb3_e-vc9kSL2FDcFO_8',
    )
    expect(key).toHaveLength(65)
    expect(key[0]).toBe(0x04)
    expect(key[64]).toBe(0xff)
  })
})
