import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { openPage } from '../../lib/appPages'
import { MessageText } from './MessageText'

vi.mock('../../lib/appPages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/appPages')>()),
  openPage: vi.fn(),
}))

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Where the app is, as the router has it. */
function Where() {
  const { pathname, search, hash } = useLocation()
  return createElement('output', null, pathname + search + hash)
}

describe('MessageText', () => {
  let host: HTMLDivElement
  let root: Root
  let open: ReturnType<typeof vi.spyOn>
  /** Whether the app kept the browser from following the last click. */
  let prevented: boolean | null
  const stopBrowser = (e: Event) => {
    prevented = e.defaultPrevented
    // jsdom can't follow a link: the browser's part ends here.
    e.preventDefault()
  }

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    open = vi.spyOn(window, 'open').mockReturnValue(null)
    prevented = null
    document.addEventListener('click', stopBrowser)
    document.addEventListener('auxclick', stopBrowser)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.removeEventListener('click', stopBrowser)
    document.removeEventListener('auxclick', stopBrowser)
    vi.restoreAllMocks()
    vi.mocked(openPage).mockReset()
  })

  function render(text: string) {
    act(() =>
      root.render(
        createElement(MemoryRouter, { initialEntries: ['/messages/c1'] }, createElement(MessageText, { text }), createElement(Where)),
      ),
    )
  }

  const link = () => host.querySelector('a')!
  const where = () => host.querySelector('output')!.textContent
  const dialog = () => host.querySelector('dialog[open]')
  const button = (label: string) => [...host.querySelectorAll('dialog button')].find((b) => b.textContent === label) as HTMLElement

  function click(target: Element, init: MouseEventInit = {}, type = 'click') {
    act(() => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }))
    })
  }

  it('renders the text as Markdown', () => {
    render('**hi**')
    expect(host.querySelector('strong')?.textContent).toBe('hi')
  })

  it('opens a link of this server inside the app', () => {
    render(`[me](${location.origin}/u/olena?x=1#y)`)
    click(link())
    expect(prevented).toBe(true)
    expect(where()).toBe('/u/olena?x=1#y')
    expect(dialog()).toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('opens a page of this server that the app has no route for with a full load', () => {
    render(`[post](${location.origin}/posts/abc)`)
    click(link())
    expect(prevented).toBe(true)
    expect(openPage).toHaveBeenCalledWith(`${location.origin}/posts/abc`)
    expect(where()).toBe('/messages/c1')
    expect(dialog()).toBeNull()
  })

  it('names the site apart from the address, so a name before @ can\'t pass for it', () => {
    render('[pletyvo.social](https://pletyvo.social@evil.example/x)')
    click(link())
    expect(host.querySelector('dialog [data-host]')?.textContent).toBe('evil.example')
  })

  it('asks before a link to another site, showing where it goes', () => {
    render('[pletyvo.social](https://evil.example/a)')
    click(link())
    expect(prevented).toBe(true)
    expect(dialog()).not.toBeNull()
    expect(host.querySelector('dialog [data-address]')?.textContent).toBe('https://evil.example/a')
    expect(where()).toBe('/messages/c1')
    expect(open).not.toHaveBeenCalled()
  })

  it('opens it in a new tab only after Open', () => {
    render('[pletyvo.social](https://evil.example/a)')
    click(link())
    act(() => button('Open').click())
    expect(open).toHaveBeenCalledWith('https://evil.example/a', '_blank', 'noopener,noreferrer')
    expect(dialog()).toBeNull()
  })

  it('shows and opens an address with its part after #', () => {
    render('https://example.org/a#12ej98431')
    click(link())
    expect(host.querySelector('dialog [data-address]')?.textContent).toBe('https://example.org/a#12ej98431')
    act(() => button('Open').click())
    expect(open).toHaveBeenCalledWith('https://example.org/a#12ej98431', '_blank', 'noopener,noreferrer')
  })

  it('does nothing on Cancel', () => {
    render('https://evil.example/a')
    click(link())
    act(() => button('Cancel').click())
    expect(open).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
  })

  it('asks also on a Ctrl click and a middle click', () => {
    render('https://evil.example/a')
    click(link(), { ctrlKey: true })
    expect(prevented).toBe(true)
    expect(dialog()).not.toBeNull()
    act(() => button('Cancel').click())

    prevented = null
    click(link(), { button: 1 }, 'auxclick')
    expect(prevented).toBe(true)
    expect(dialog()).not.toBeNull()
  })

  it('lets a Ctrl click on a link of this server go to the browser', () => {
    render(`${location.origin}/u/olena`)
    click(link(), { ctrlKey: true })
    expect(prevented).toBe(false)
    expect(where()).toBe('/messages/c1')
    expect(dialog()).toBeNull()
  })
})
