import type { Image } from '@pletyvo/types'
import { act } from '@testing-library/react-native'
import { go, openApp, page, press, signedInBefore } from '../../test/app'
import { phone } from '../../test/phone'
import { clipOf, pictureOf, postOf } from '../../test/posts'
import { serve } from '../../test/server'

/** The feed with a post that has these pictures and videos. */
async function feedWith(...media: Image[]) {
  signedInBefore()
  serve({ 'GET /feed': { items: [postOf({ media })], nextCursor: null }, 'GET /friends': { items: [], nextCursor: null } })
  return openApp()
}

const names = () => page().getAllByRole('button').map(({ props }) => props.accessibilityLabel as string)
const clip = (id: string) => `https://pletyvo.net.ua/media/${id}.mp4`
const buttons = () => names().filter((name) => name.startsWith('Play video'))
const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms))

describe('pictures', () => {
  test('go by what is said of them, or by their number', async () => {
    await feedWith(pictureOf('a', { altText: 'A cat' }), pictureOf('b'))
    expect(names()).toEqual(expect.arrayContaining(['A cat', 'Open photo 2 of 2']))
    expect(page().getAllByText('ALT', { includeHiddenElements: true })).toHaveLength(1)
  })

  test('are shown small, four at most, and the fourth says how many more there are', async () => {
    await feedWith(...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => pictureOf(id)))
    expect(names().filter((name) => name.startsWith('Open photo'))).toHaveLength(4)
    expect(page().getByText('+2', { includeHiddenElements: true })).toBeOnTheScreen()
    const shown = page().getAllByTestId('picture', { includeHiddenElements: true })
    expect(shown[0].props.source).toEqual([{ uri: 'https://pletyvo.net.ua/media/a-small.webp' }])
  })

  test('open in the viewer, with all of them', async () => {
    const app = await feedWith(...['a', 'b', 'c', 'd', 'e'].map((id) => pictureOf(id)))
    await press('Open photo 2 of 5')
    expect(app.path()).toBe('/photo')
    expect(page().getByText('2 of 5')).toBeOnTheScreen()
  })
})

describe('videos', () => {
  test('are their picture and length until they are played: nothing of them is asked for', async () => {
    await feedWith(clipOf('a'))
    expect(page().getByText('1:07')).toBeOnTheScreen()
    expect(phone.videos()).toEqual([])
    await press('Play video 1 of 1')
    expect(phone.videos()).toEqual([{ address: clip('a'), playing: true }])
  })

  test('play one at a time', async () => {
    await feedWith(clipOf('a'), clipOf('b'))
    await press('Play video 1 of 2')
    await press('Play video 2 of 2')
    expect(phone.videos()).toEqual([
      { address: clip('a'), playing: false },
      { address: clip('b'), playing: true },
    ])
    await phone.press('play', clip('a'))
    expect(phone.videos().map(({ playing }) => playing)).toEqual([true, false])
  })

  test('stop once they have left the screen', async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    phone.scroll(250)
    await wait(1000)
    expect(phone.videos()[0].playing).toBe(true)
    phone.scroll(301)
    await wait(1000)
    expect(phone.videos()[0].playing).toBe(false)
  })

  test('stop once another page is over them', async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    await go('/friends')
    expect(phone.videos()[0].playing).toBe(false)
  })

  test('that have stopped by themselves have their button again, which goes on with them', async () => {
    await feedWith(clipOf('a'), clipOf('b'))
    await press('Play video 1 of 2')
    expect(buttons()).toEqual(['Play video 2 of 2'])
    await press('Play video 2 of 2')
    expect(buttons()).toEqual(['Play video 1 of 2'])

    phone.scroll(301)
    await wait(1000)
    phone.scroll(0)
    expect(buttons()).toEqual(['Play video 1 of 2', 'Play video 2 of 2'])
    await press('Play video 2 of 2')
    expect(phone.videos().map(({ playing }) => playing)).toEqual([false, true])
    expect(buttons()).toEqual(['Play video 1 of 2'])
  })

  test("have one set of buttons at a time: the phone's own while they are in someone's hands", async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    const own = () => page().getByTestId('video').props.nativeControls
    expect(own()).toBe(true)
    await phone.press('pause', clip('a'))
    expect(buttons()).toEqual([])
    expect(own()).toBe(true)

    // Paused and left behind: the phone's own buttons are gone by the time one comes back.
    phone.scroll(301)
    await wait(1000)
    expect(buttons()).toEqual(['Play video 1 of 1'])
    expect(own()).toBe(false)
  })

  test('that have ended have their button again, which plays them from the beginning', async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    await phone.ends(clip('a'))
    expect(phone.playedTo(clip('a'))).toBe(67)
    await press('Play video 1 of 1')
    expect(phone.videos()).toEqual([{ address: clip('a'), playing: true }])
    expect(phone.playedTo(clip('a'))).toBe(0)
    expect(buttons()).toEqual([])

    // One that has only been stopped goes on from where it was.
    phone.playsTo(clip('a'), 12)
    phone.scroll(301)
    await wait(1000)
    await press('Play video 1 of 1')
    expect(phone.videos()[0].playing).toBe(true)
    expect(phone.playedTo(clip('a'))).toBe(12)
  })

  test("have the phone's own buttons in full screen also at their end: the way out is among them", async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    const video = () => page().getByTestId('video').props
    await act(async () => video().onFullscreenEnter())
    await phone.ends(clip('a'))
    expect(video().nativeControls).toBe(true)
    await act(async () => video().onFullscreenExit())
    expect(video().nativeControls).toBe(false)
    expect(buttons()).toEqual(['Play video 1 of 1'])
  })

  test('go on in full screen, wherever the page under them has gone as the phone was turned', async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    const video = () => page().getByTestId('video').props
    await act(async () => video().onFullscreenEnter())
    phone.scroll(2000)
    await wait(2000)
    expect(phone.videos()[0].playing).toBe(true)
    await act(async () => video().onFullscreenExit())
    await wait(1000)
    expect(phone.videos()[0].playing).toBe(false)
  })

  test('that were paused in full screen have their button on the page', async () => {
    await feedWith(clipOf('a'))
    await press('Play video 1 of 1')
    const video = () => page().getByTestId('video').props
    await act(async () => video().onFullscreenEnter())
    await phone.press('pause', clip('a'))
    expect(buttons()).toEqual([])
    await act(async () => video().onFullscreenExit())
    await press('Play video 1 of 1')
    expect(phone.videos()[0].playing).toBe(true)

    // One that still plays goes on.
    await act(async () => video().onFullscreenEnter())
    await act(async () => video().onFullscreenExit())
    expect(buttons()).toEqual([])
  })

  test('keep their picture under them until they have come, and have it over them once they have ended', async () => {
    await feedWith(clipOf('a'))
    const pictures = () => page().getAllByTestId('video picture', { includeHiddenElements: true })
    expect(pictures()).toHaveLength(1)
    await press('Play video 1 of 1')
    expect(pictures()).toHaveLength(1)
    await phone.ends(clip('a'))
    expect(pictures()).toHaveLength(2)
    await press('Play video 1 of 1')
    expect(pictures()).toHaveLength(1)
  })

  test('go above the pictures, which open without them', async () => {
    await feedWith(pictureOf('a'), clipOf('b'), pictureOf('c'))
    expect(names().filter((name) => /^(Play|Open) /.test(name))).toEqual([
      'Play video 1 of 1',
      'Open photo 1 of 2',
      'Open photo 2 of 2',
    ])
    await press('Open photo 2 of 2')
    expect(page().getByText('2 of 2')).toBeOnTheScreen()
  })
})
