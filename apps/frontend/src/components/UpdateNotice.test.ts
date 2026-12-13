import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n'
import { reloadAfterNavigation } from '../lib/appUpdate'
import { UpdateNotice } from './UpdateNotice'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// A new version is ready; whether a move reloads is what the notice decides.
vi.mock('../lib/appUpdate', () => ({
  reloadAfterNavigation: vi.fn(),
  reloadForUpdate: vi.fn(),
  useUpdateReady: () => true,
}))

describe('UpdateNotice', () => {
  let root: Root
  let navigate: NavigateFunction

  function Probe() {
    navigate = useNavigate()
    return null
  }

  beforeEach(() => {
    vi.mocked(reloadAfterNavigation).mockClear()
    root = createRoot(document.createElement('div'))
    act(() =>
      root.render(createElement(MemoryRouter, { initialEntries: ['/me'] }, createElement(UpdateNotice), createElement(Probe))),
    )
  })

  afterEach(() => act(() => root.unmount()))

  const go = (to: string, replace = false) =>
    act(async () => {
      await navigate(to, { replace })
    })

  it('keeps the page when a menu item or a notification opens the page already open', async () => {
    await go('/me')
    expect(reloadAfterNavigation).not.toHaveBeenCalled()
  })

  it('loads the new version on a move to another page', async () => {
    await go('/u/olena')
    expect(reloadAfterNavigation).toHaveBeenCalledOnce()
  })

  it('waits when the page changes its own address', async () => {
    await go('/u/olena', true)
    expect(reloadAfterNavigation).not.toHaveBeenCalled()
  })
})
