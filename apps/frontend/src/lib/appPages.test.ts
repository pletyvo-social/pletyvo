import { describe, expect, it } from 'vitest'
import { isAppPage } from './appPages'

describe('isAppPage', () => {
  it('knows the pages the app shows', () => {
    for (const path of ['/feed', '/me', '/u/olena', '/u/olena/photos/posts', '/p/abc', '/groups', '/g/garden', '/g/garden/settings/members', '/persona/kit', '/messages', '/messages/c1', '/settings'])
      expect(isAppPage(path), path).toBe(true)
  })

  it('leaves the server its own addresses', () => {
    for (const path of ['/posts/abc', '/users/olena', '/groups/garden', '/personas/kit', '/media/x.jpg', '/api/v1/posts', '/.well-known/webfinger', '/inbox'])
      expect(isAppPage(path), path).toBe(false)
  })
})
