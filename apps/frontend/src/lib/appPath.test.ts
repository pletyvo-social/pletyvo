import { describe, expect, it } from 'vitest'
import { isAppPath } from './appPath'

describe('isAppPath', () => {
  it("takes the app's own paths only", () => {
    expect(isAppPath('/u/olena')).toBe(true)
    expect(isAppPath('/notifications')).toBe(true)
    expect(isAppPath('//evil.example/x')).toBe(false)
    expect(isAppPath('/\\evil.example')).toBe(false)
    expect(isAppPath('https://evil.example')).toBe(false)
    expect(isAppPath('u/olena')).toBe(false)
  })
})
