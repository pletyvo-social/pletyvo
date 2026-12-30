import type { Readout } from '@pletyvo/core/e2ee/device'
import type { FileRef } from '@pletyvo/core/messages/files'
import type { Shown, Thread } from '@pletyvo/core/messages/thread'
import type { MessageRow } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import { MessageBubble } from './MessageBubble'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const row = (mine: boolean): MessageRow => ({
  id: 'm1',
  conversationId: 'c1',
  senderUri: 'https://example.org/users/olena',
  mine,
  clientId: 'k1',
  keyId: 'key1',
  ciphertext: 'x',
  attachments: [],
  createdAt: '2026-12-17T10:00:00.000Z',
  deletedAt: null,
  expiresAt: null,
  retention: null,
  reactions: [],
})

const ok = (text: string, attachments: FileRef[] = []): Readout => ({
  status: 'ok',
  payload: { v: 1, type: 'text', text, sentAt: '2026-12-17T10:00:00.000Z', attachments },
})

const shownRow = (mine: boolean, readout: Readout, reactions: { emoji: string; mine: boolean }[] = []): Shown => ({
  kind: 'row',
  id: 'm1',
  row: row(mine),
  readout,
  reactions,
})

describe('MessageBubble menu', () => {
  let host: HTMLDivElement
  let root: Root
  let thread: Thread
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>

  beforeEach(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    thread = { remove: vi.fn().mockResolvedValue(undefined), retry: vi.fn(), discard: vi.fn(), react: vi.fn().mockResolvedValue(undefined) } as unknown as Thread
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  function render(shown: Shown, remote = false, accepted = true, canReact = false) {
    act(() =>
      root.render(
        createElement(MemoryRouter, null, createElement(MessageBubble, { shown, thread, otherName: 'Olena', remote, accepted, canReact })),
      ),
    )
  }

  it('ends a text with its time, and gives files a line for it', () => {
    const bubble = () => host.querySelector<HTMLElement>('[data-mine]')!.firstElementChild as HTMLElement
    render(shownRow(true, ok('Hi')))
    expect(bubble().hasAttribute('data-tail')).toBe(true)
    expect(bubble().style.getPropertyValue('--time-ch')).toBe(String(bubble().querySelector('time')!.textContent!.length))
    render(shownRow(true, ok('Hi', [{ id: 'f1', name: 'notes.pdf', size: 3, type: 'application/pdf' } as FileRef])))
    expect(bubble().hasAttribute('data-tail')).toBe(false)
  })

  it('says who wrote it to someone who sees neither its side nor its colour', () => {
    const start = () => host.querySelector('[class*=bubble]')!.textContent
    render(shownRow(false, ok('Hi')))
    expect(start()).toMatch(/^Olena: Hi/)
    render(shownRow(true, ok('Hi')))
    expect(start()).toMatch(/^You: Hi/)
    render(shownRow(false, { status: 'deleted' }))
    expect(start()).toMatch(/^Olena: Message deleted/)
    render({
      kind: 'outgoing',
      id: 'x',
      outgoing: { clientId: 'x', text: 'Hi', files: [], sealed: null, state: 'sending', progress: null, error: null, startedAt: '2026-12-17T10:00:00.000Z' },
    })
    expect(start()).toMatch(/^You: Hi/)
  })

  it('fades a message on its way, and not one that was refused: that one is there to be read', () => {
    const outgoing = { clientId: 'x', text: 'Hi', files: [], sealed: null, progress: null, error: null, startedAt: '2026-12-17T10:00:00.000Z' }
    const faded = () => host.querySelector('[class*=bubble]')!.hasAttribute('data-pending')
    render({ kind: 'outgoing', id: 'x', outgoing: { ...outgoing, state: 'sending' } })
    expect(faded()).toBe(true)
    render({ kind: 'outgoing', id: 'x', outgoing: { ...outgoing, state: 'failed' } })
    expect(faded()).toBe(false)
  })

  it("keeps a phone's keyboard open when a message that wasn't sent is tried again", () => {
    const outgoing = { clientId: 'x', text: 'Hi', files: [], sealed: null, progress: null, error: null, startedAt: '2026-12-17T10:00:00.000Z' }
    render({ kind: 'outgoing', id: 'x', outgoing: { ...outgoing, state: 'failed' } })
    for (const button of host.querySelectorAll('[role="alert"] button')) {
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(press)
      // Otherwise the press takes the focus from the field.
      expect(press.defaultPrevented).toBe(true)
    }
    expect.assertions(2)
  })

  it('waits for acceptance before contacting the remote sticker server', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const shown = shownRow(false, {
      status: 'ok',
      payload: { v: 1, type: 'sticker', sticker: { id, caption: 'Cat' }, sentAt: '2026-12-17T10:00:00.000Z' },
    })
    render(shown, true, false)
    expect(host.querySelector('img')).toBeNull()
    render(shown, true, true)
    expect(host.querySelector('img')?.src).toBe(`https://example.org/api/v1/stickers/${id}/image`)
  })

  const moreButton = () => host.querySelector<HTMLElement>('button[aria-haspopup="menu"]')
  const menu = () => host.querySelector('[role="menu"]')
  // The menu's items, not the chevron among the quick reactions above them.
  const items = () => [...host.querySelectorAll('li:not([data-menu-top]) > [role="menuitem"]')].map((item) => item.textContent)
  const item = (label: string) => [...host.querySelectorAll<HTMLElement>('li:not([data-menu-top]) > [role="menuitem"]')].find((i) => i.textContent === label)!
  const text = () => host.querySelector<HTMLElement>('p')!

  /** A finger, pen or mouse going down on `target`. */
  function press(target: Element, pointerType: string) {
    const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    act(() => {
      target.dispatchEvent(event)
    })
  }

  /** Fires `type` on `target` (at a point of the window, if given); whether nothing prevented its default. */
  function fire(target: Element, type: string, at: { clientX: number; clientY: number } = { clientX: 0, clientY: 0 }): boolean {
    let notPrevented = true
    act(() => {
      notPrevented = target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...at }))
    })
    return notPrevented
  }

  function tap(target: Element, at?: { clientX: number; clientY: number }) {
    press(target, 'touch')
    fire(target, 'click', at)
  }

  it('shows ⋯ on their message with only Copy', () => {
    render(shownRow(false, ok('hi')))
    act(() => moreButton()!.click())
    expect(items()).toEqual(['Copy'])
  })

  it('shows Copy and Delete on mine', () => {
    render(shownRow(true, ok('hi')))
    act(() => moreButton()!.click())
    expect(items()).toEqual(['Copy', 'Delete'])
  })

  it('shows no ⋯ on their message with files only', () => {
    const file = { id: 'f1', key: 'k', name: 'a.pdf', type: 'application/pdf', size: 10 } as FileRef
    render(shownRow(false, ok('  ', [file])))
    expect(moreButton()).toBeNull()
  })

  it('shows no ⋯ on a message that says nothing', () => {
    render(shownRow(true, { status: 'deleted' }))
    expect(moreButton()).toBeNull()
    render(shownRow(false, { status: 'unreadable' }))
    expect(moreButton()).toBeNull()
  })

  it('copies the text as written', async () => {
    render(shownRow(false, ok('**hi** [a](https://x.example)')))
    act(() => moreButton()!.click())
    await act(async () => item('Copy').click())
    expect(writeText).toHaveBeenCalledWith('**hi** [a](https://x.example)')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Copied')
  })

  it('says when copying fails', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    render(shownRow(false, ok('hi')))
    act(() => moreButton()!.click())
    await act(async () => item('Copy').click())
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't copy the message.")
  })

  it('opens the menu on a right click, and keeps the native menu on a link', () => {
    render(shownRow(false, ok('hi https://x.example')))
    press(host.querySelector('a')!, 'mouse')
    expect(fire(host.querySelector('a')!, 'contextmenu')).toBe(true)
    expect(menu()).toBeNull()

    press(text(), 'mouse')
    expect(fire(text(), 'contextmenu')).toBe(false)
    expect(menu()).not.toBeNull()
  })

  it('keeps the browser\'s menu on a selection that reaches into the bubble from another', () => {
    render(shownRow(false, ok('hi there')))
    const before = document.createElement('p')
    before.textContent = 'an earlier message'
    document.body.prepend(before)
    const range = document.createRange()
    range.setStart(before.firstChild!, 3)
    range.setEnd(text().firstChild!, 2)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    press(text(), 'mouse')
    expect(fire(text(), 'contextmenu')).toBe(true)
    expect(menu()).toBeNull()
    getSelection()!.removeAllRanges()
    before.remove()
  })

  it('opens the menu where the message was right-clicked or tapped, and at ⋯ from ⋯', () => {
    render(shownRow(false, ok('hi')))
    press(text(), 'mouse')
    fire(text(), 'contextmenu', { clientX: 120, clientY: 300 })
    expect(host.querySelector<HTMLElement>('[role="menu"]')!.style.position).toBe('fixed')
    act(() => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))

    tap(text(), { clientX: 60, clientY: 200 })
    expect(host.querySelector<HTMLElement>('[role="menu"]')!.style.position).toBe('fixed')
    tap(text())

    act(() => moreButton()!.click())
    expect(host.querySelector<HTMLElement>('[role="menu"]')!.style.position).toBe('')
  })

  it('leaves a long press on a touch screen to the browser', () => {
    render(shownRow(false, ok('hi')))
    press(text(), 'touch')
    expect(fire(text(), 'contextmenu')).toBe(true)
    expect(menu()).toBeNull()
  })

  it('opens the menu on a tap, not on a mouse click', () => {
    render(shownRow(false, ok('hi')))
    press(text(), 'mouse')
    fire(text(), 'click')
    expect(menu()).toBeNull()

    tap(text())
    expect(menu()).not.toBeNull()
  })

  it("keeps a phone's keyboard open on a tap for the menu, and leaves other presses to the browser", () => {
    render(shownRow(false, ok(`hi ${location.origin}/u/olena`)))
    // No keyboard: a press may start a selection.
    expect(fire(text(), 'mousedown')).toBe(true)
    const view = Object.assign(new EventTarget(), { height: document.documentElement.clientHeight - 330, offsetTop: 0, pageTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: view })
    try {
      // Else the press takes the focus from the field: the keyboard closes, the thread moves, and the menu goes.
      expect(fire(text(), 'mousedown')).toBe(false)
      expect(fire(host.querySelector('a')!, 'mousedown')).toBe(true)
    } finally {
      Reflect.deleteProperty(window, 'visualViewport')
    }
  })

  it('does not open the menu on a tap on a link', () => {
    render(shownRow(false, ok(`${location.origin}/u/olena`)))
    tap(host.querySelector('a')!)
    expect(menu()).toBeNull()
  })

  it('does not open the menu on a tap on a file tile', () => {
    const file = { id: 'f1', key: 'k', name: 'a.pdf', type: 'application/pdf', size: 10 } as FileRef
    render(shownRow(false, ok('hi', [file])))
    tap([...host.querySelectorAll('span')].find((span) => span.textContent === 'a.pdf')!)
    expect(menu()).toBeNull()
  })

  it('does not open the menu when a tap dismisses a dialog in the bubble', () => {
    render(shownRow(false, ok('https://evil.example/a')))
    tap(host.querySelector('a')!)
    const dialog = host.querySelector('dialog[open]')!
    expect(dialog).not.toBeNull()
    // A tap on the backdrop lands on the <dialog> itself.
    tap(dialog)
    expect(host.querySelector('dialog[open]')).toBeNull()
    expect(menu()).toBeNull()
  })

  it('keeps the browser\'s own menu on a dialog in the bubble', () => {
    render(shownRow(false, ok('https://evil.example/a')))
    press(host.querySelector('a')!, 'mouse')
    fire(host.querySelector('a')!, 'click')
    const address = host.querySelector('dialog [data-address]')!
    press(address, 'mouse')
    expect(fire(address, 'contextmenu')).toBe(true)
    expect(menu()).toBeNull()
  })

  it('closes on a second tap and stays closed', () => {
    render(shownRow(false, ok('hi')))
    tap(text())
    expect(menu()).not.toBeNull()
    tap(text())
    expect(menu()).toBeNull()
  })

  it('deletes through the confirm dialog', () => {
    render(shownRow(true, ok('hi')))
    act(() => moreButton()!.click())
    act(() => item('Delete').click())
    const confirm = [...host.querySelectorAll<HTMLElement>('dialog[open] button')].find((b) => b.textContent === 'Delete')!
    act(() => confirm.click())
    expect(thread.remove).toHaveBeenCalledWith('m1')
  })

  it('renders Markdown in a message still sending, without a menu', () => {
    render({
      kind: 'outgoing',
      id: 'o1',
      outgoing: { clientId: 'o1', text: '**x**', files: [], sealed: null, state: 'sending', error: null, progress: null, startedAt: '2026-12-17T10:00:00.000Z' },
    })
    expect(host.querySelector('strong')?.textContent).toBe('x')
    expect(moreButton()).toBeNull()
  })

  describe('reactions', () => {
    const sticker: Readout = {
      status: 'ok',
      payload: { v: 1, type: 'sticker', sticker: { id: '00000000-0000-4000-8000-000000000001', caption: 'Cat' }, sentAt: '2026-12-17T10:00:00.000Z' },
    }
    const quick = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="group"] button')]
    const chips = () => [...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="Reactions"] button')]

    it("gives the other person's sticker a menu of the quick reactions alone", () => {
      render(shownRow(false, sticker), false, true, true)
      act(() => moreButton()!.click())
      expect(quick().map((b) => b.textContent)).toEqual(['👍', '❤️', '😂', '😮', '😢', '🔥', ''])
      expect(items()).toEqual([])
    })

    it('puts the quick reactions above Copy, and none on a message that says nothing', () => {
      render(shownRow(false, ok('hi')), false, true, true)
      act(() => moreButton()!.click())
      expect(quick()).toHaveLength(7)
      expect(items()).toEqual(['Copy'])
      render(shownRow(false, { status: 'deleted' }), false, true, true)
      expect(moreButton()).toBeNull()
    })

    // In a menu, what is chosen from are its items: one of the emoji, checked, or the chevron.
    it('gives the quick reactions in the menu the roles of menu items', () => {
      render(shownRow(false, ok('hi'), [{ emoji: '😂', mine: true }]), false, true, true)
      act(() => moreButton()!.click())
      const emoji = quick().slice(0, 6)
      expect(emoji.map((b) => b.getAttribute('role'))).toEqual(Array(6).fill('menuitemradio'))
      expect(emoji.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false', 'false', 'false'])
      expect(emoji.some((b) => b.hasAttribute('aria-pressed'))).toBe(false)
      expect(quick()[6].getAttribute('role')).toBe('menuitem')
      expect(quick()[6].getAttribute('aria-label')).toBe('More emoji')
    })

    it('reacts from the quick row, and closes the menu', () => {
      render(shownRow(false, ok('hi')), false, true, true)
      act(() => moreButton()!.click())
      act(() => quick().find((b) => b.textContent === '🔥')!.click())
      expect(thread.react).toHaveBeenCalledWith('m1', '🔥')
      expect(menu()).toBeNull()
    })

    it("takes the person's reaction back from its chip, and gives theirs from the other's", () => {
      render(shownRow(false, ok('hi'), [{ emoji: '😂', mine: false }, { emoji: '🔥', mine: true }]), false, true, true)
      expect(chips().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
        ['😂1', 'false'],
        ['🔥1', 'true'],
      ])
      act(() => chips()[1].click())
      expect(thread.react).toHaveBeenLastCalledWith('m1', null)
      act(() => chips()[0].click())
      expect(thread.react).toHaveBeenLastCalledWith('m1', '😂')
    })

    it('counts one emoji the two people both gave', () => {
      render(shownRow(false, ok('hi'), [{ emoji: '👍', mine: false }, { emoji: '👍', mine: true }]), false, true, true)
      expect(chips().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['👍2', 'true']])
    })

    it('says when a reaction was refused', async () => {
      vi.mocked(thread.react).mockRejectedValue(new Error('offline'))
      render(shownRow(false, ok('hi')), false, true, true)
      act(() => moreButton()!.click())
      await act(async () => quick()[0].click())
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't send your reaction.")
    })

    it('opens every emoji from the chevron, in place of the menu', () => {
      render(shownRow(false, ok('hi')), false, true, true)
      act(() => moreButton()!.click())
      act(() => host.querySelector<HTMLButtonElement>('[role="menu"] button[aria-label="More emoji"]')!.click())
      expect(menu()).toBeNull()
      expect(document.querySelector('dialog input[type="search"]')).not.toBeNull()
    })

    it('shows reactions but takes none where the chat does not take them', () => {
      render(shownRow(false, ok('hi'), [{ emoji: '😂', mine: false }]), false, false, false)
      act(() => moreButton()!.click())
      expect(quick()).toEqual([])
      expect(chips()[0].getAttribute('aria-disabled')).toBe('true')
    })
  })
})
