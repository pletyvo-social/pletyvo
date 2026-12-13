import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lockZoomWhenInstalled } from './standaloneZoom'

const OPEN = 'width=device-width, initial-scale=1.0, viewport-fit=cover'

describe('lockZoomWhenInstalled', () => {
  let meta: HTMLMetaElement
  let add: ReturnType<typeof vi.spyOn>

  function setup(displayModeStandalone: boolean, navigatorStandalone?: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: displayModeStandalone && query === '(display-mode: standalone)' }))
    Object.defineProperty(navigator, 'standalone', { value: navigatorStandalone, configurable: true })
  }

  beforeEach(() => {
    meta = document.createElement('meta')
    meta.name = 'viewport'
    meta.content = OPEN
    document.head.append(meta)
    add = vi.spyOn(document, 'addEventListener')
  })
  afterEach(() => {
    meta.remove()
    add.mockRestore()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'standalone')
  })

  it('locks zoom in an installed app found by display-mode', () => {
    setup(true)
    lockZoomWhenInstalled()
    expect(meta.content).toContain('user-scalable=no')
    expect(add).toHaveBeenCalledWith('gesturestart', expect.any(Function))
  })

  it('locks zoom in a home-screen app found by navigator.standalone', () => {
    setup(false, true)
    lockZoomWhenInstalled()
    expect(meta.content).toContain('maximum-scale=1.0')
    expect(add).toHaveBeenCalledWith('gesturestart', expect.any(Function))
  })

  it('leaves a browser tab alone', () => {
    setup(false, false)
    lockZoomWhenInstalled()
    expect(meta.content).toBe(OPEN)
    expect(add).not.toHaveBeenCalled()
  })
})
