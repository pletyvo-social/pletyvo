import { platform } from '@pletyvo/api-client/platform'
import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { afterEach, describe, expect, it } from 'vitest'
import { publicClient, scoped, sessionClient } from './client'

const signIn = (who: string) => signedIn({ accessToken: tokenFor(who), expiresIn: 900 })

describe('sessionClient', () => {
  afterEach(() => clearSession())

  it('starts empty for another sign-in, and forgets the last one at once', () => {
    signIn('olena')
    const hers = sessionClient()
    hers.setQueryData(['feed'], 'Olena’s feed')
    expect(sessionClient()).toBe(hers)

    clearSession('signedOut')
    expect(hers.getQueryCache().getAll()).toEqual([])
    signIn('taras')
    expect(sessionClient()).not.toBe(hers)
    expect(sessionClient().getQueryData(['feed'])).toBeUndefined()
  })

  it('starts empty when someone signs in over the last sign-in', () => {
    signIn('olena')
    const hers = sessionClient()
    hers.setQueryData(['feed'], 'Olena’s feed')
    signIn('taras')
    expect(sessionClient().getQueryData(['feed'])).toBeUndefined()
    expect(hers.getQueryCache().getAll()).toEqual([])
  })

  it('keeps what anyone may read across a sign-out', () => {
    publicClient().setQueryData(['instance'], 'pletyvo.test')
    signIn('olena')
    clearSession('signedOut')
    expect(publicClient().getQueryData(['instance'])).toBe('pletyvo.test')
  })
})

describe('scoped', () => {
  it('starts a key with the server it is from', () => {
    expect(scoped(['one', '/feed'])).toEqual([platform().server(), 'one', '/feed'])
  })
})
