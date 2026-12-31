import type { Image } from '@pletyvo/types'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { AccessibilityInfo, StyleSheet } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { getAnimatedStyle } from 'react-native-reanimated'
import { clock, go, goBack, openApp, page, press, signedInBefore } from '../../test/app'
import { phone } from '../../test/phone'
import { pictureOf, postOf } from '../../test/posts'
import { serve } from '../../test/server'
import { hand, type Point } from '../../test/touch'

const FRAME = { width: 400, height: 600 }
const MIDDLE: Point = [200, 300]

/** The viewer with the photos of a post, opened at the first one or at `at`. */
async function viewing(media: Image[] = ['a', 'b', 'c'].map((id) => pictureOf(id)), { at = 1, content = '<p>Hello</p>' } = {}) {
  signedInBefore()
  serve({ 'GET /feed': { items: [postOf({ media, content })], nextCursor: null } })
  const app = await openApp()
  await press(media[at - 1].altText ?? `Open photo ${at} of ${media.length}`)
  await frame(FRAME)
  return { app, finger: hand('photo') }
}

/** The thread that draws does its part with the next picture on the screen. */
const drawn = () => act(async () => jest.advanceTimersByTime(20))
const settle = () => act(async () => jest.advanceTimersByTime(1000))
async function frame(layout: { width: number; height: number }) {
  await fireEvent(page().getByTestId('frame'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, ...layout } } })
  await drawn()
}

// Its type says that it takes nothing.
const styleOf = getAnimatedStyle as unknown as (part: object) => { transform: Record<string, number>[] }

/** How the photo in view is moved and enlarged. */
async function zoom() {
  await drawn()
  const { transform } = styleOf(page().getByTestId('zoomed'))
  const { translateX, translateY, scale } = Object.assign({}, ...transform) as Record<string, number>
  return { x: Math.round(translateX * 100) / 100, y: Math.round(translateY * 100) / 100, scale }
}
const WHOLE = { x: 0, y: 0, scale: 1 }
const photo = () => page().getByLabelText(/^(Photo|A cat)$/)
const turn = (way: 'increment' | 'decrement') => fireEvent(photo(), 'accessibilityAction', { nativeEvent: { actionName: way } })

describe('what it shows', () => {
  test('the author, when and the words of the post, the number of the photo and what is said of it', async () => {
    await viewing([pictureOf('a', { altText: 'A cat' }), pictureOf('b')])
    for (const words of ['Taras', '1 hour ago', 'Hello', '1 of 2', 'A cat']) expect(page().getByText(words)).toBeOnTheScreen()
  })

  test('nothing by a number when there is one photo only', async () => {
    await viewing([pictureOf('a')])
    expect(page().queryByLabelText('All photos')).toBeNull()
    expect(page().queryByText(/Swipe sideways/, { includeHiddenElements: true })).toBeNull()
  })

  test('the clock of the phone in light, on its dark ground', async () => {
    await viewing()
    expect(clock()).toBe('light')
    await press('Close')
    expect(clock()).toBe('dark')
  })

  test('the page under it, through its ground', async () => {
    await viewing()
    const grounds: unknown[] = []
    for (let part = page().getByTestId('frame').parent; part && part.type !== 'RNSScreenStack'; part = part.parent)
      grounds.push(StyleSheet.flatten(part.props.style)?.backgroundColor)
    expect(grounds.filter((color) => color && color !== 'transparent')).toEqual([])
  })

  test('all of itself: the keyboard of a comment that was being written goes', async () => {
    jest.mocked(KeyboardController.dismiss).mockClear()
    await viewing()
    expect(KeyboardController.dismiss).toHaveBeenCalledTimes(1)
  })

  test('three lines of long words, and all of them when asked', async () => {
    await viewing([pictureOf('a')], { content: '<p>A long story</p>' })
    await fireEvent(page().getByText('A long story'), 'textLayout', { nativeEvent: { lines: [{}, {}, {}, {}] } })
    expect(page().getByText('A long story')).toHaveProp('numberOfLines', 3)
    await press('Show more')
    expect(page().getByText('A long story')).not.toHaveProp('numberOfLines', 3)
    await press('Show less')
    expect(page().getByText('A long story')).toHaveProp('numberOfLines', 3)
  })

  test('no button for words that are not long', async () => {
    await viewing()
    await fireEvent(page().getByText('Hello'), 'textLayout', { nativeEvent: { lines: [{}] } })
    expect(page().queryByText('Show more')).toBeNull()
  })
})

describe('going from one photo to another', () => {
  test('a swipe turns to the next one, and back', async () => {
    const { finger } = await viewing()
    await finger.swipe([300, 300], [200, 300])
    await settle()
    expect(page().getByText('2 of 3')).toBeOnTheScreen()
    await finger.swipe([200, 300], [300, 300])
    await settle()
    expect(page().getByText('1 of 3')).toBeOnTheScreen()
  })

  test('not past the last one', async () => {
    const { finger } = await viewing(undefined, { at: 3 })
    await finger.swipe([300, 300], [100, 300])
    await settle()
    expect(page().getByText('3 of 3')).toBeOnTheScreen()
  })

  test('a short flick is enough, a short slow swipe is not', async () => {
    const { finger } = await viewing()
    await finger.swipe([300, 300], [265, 300], 600)
    await settle()
    expect(page().getByText('1 of 3')).toBeOnTheScreen()
    await finger.swipe([300, 300], [265, 300], 40)
    await settle()
    expect(page().getByText('2 of 3')).toBeOnTheScreen()
  })

  test('by the dots', async () => {
    await viewing()
    await press('3 of 3')
    expect(page().getByText('3 of 3')).toBeOnTheScreen()
    expect(page().getByRole('button', { name: '3 of 3' })).toBeSelected()
  })

  test('by small pictures when there are more than ten', async () => {
    await viewing(Array.from({ length: 12 }, (_, n) => pictureOf(`${n}`)))
    expect(page().getAllByTestId('thumbnail', { includeHiddenElements: true }).length).toBeGreaterThan(4)
    await press('5 of 12')
    expect(page().getByText('5 of 12')).toBeOnTheScreen()
  })

  test('by a screen reader, which hears where it is, and no further than the last one', async () => {
    await viewing()
    expect(photo()).toHaveAccessibilityValue({ text: '1 of 3' })
    const offered = () => (photo().props.accessibilityActions as { name: string; label: string }[]).map(({ label }) => label)
    expect(offered()).toEqual(['Next photo'])
    await turn('increment')
    expect(photo()).toHaveAccessibilityValue({ text: '2 of 3' })
    expect(offered()).toEqual(['Next photo', 'Previous photo'])
    await turn('increment')
    expect(offered()).toEqual(['Previous photo'])
  })
})

describe('on a phone that lies on its side', () => {
  const lie = () => act(async () => phone.window({ width: 874, height: 402, left: 62, right: 62 }))
  const stand = () => act(async () => phone.window({ width: 402, height: 874, left: 0, right: 0 }))
  /** All of the viewer: its ground, and the photo with the bar and the words, or with the column that holds these. */
  const whole = () => page().getByTestId('frame').parent!
  const direction = () => StyleSheet.flatten(whole().props.style).flexDirection ?? 'column'

  test('the photo has all of its height, and its words are beside it', async () => {
    await viewing([pictureOf('a', { altText: 'A cat' }), pictureOf('b')])
    await stand()
    expect(direction()).toBe('column')
    const parts = whole().children.length
    await lie()
    expect(direction()).toBe('row')
    expect(whole().children).toHaveLength(parts - 1)
    expect(StyleSheet.flatten(page().getByTestId('frame').props.style)).toMatchObject({ marginLeft: 62 })
    for (const words of ['Taras', 'Hello', '1 of 2', 'A cat']) expect(page().getByText(words)).toBeOnTheScreen()
    await press('Close')
    expect(page().getByText('Hello')).toBeOnTheScreen()
    expect(page().queryByTestId('frame')).toBeNull()
  })

  test('the next photo stays out of the words until one turns to it', async () => {
    await viewing()
    const cut = async () => {
      await drawn()
      return (getAnimatedStyle as unknown as (part: object) => { overflow: string })(photo()).overflow
    }
    await stand()
    expect(await cut()).toBe('visible')
    await lie()
    expect(await cut()).toBe('hidden')
  })

  test('the photo that was there stays: it is not loaded again', async () => {
    await viewing()
    const pictures = () => page().getByTestId('zoomed').children.length
    expect(pictures()).toBe(2)
    await fireEvent(page().getByTestId('full photo'), 'load', { nativeEvent: { source: { width: 400, height: 300 } } })
    expect(pictures()).toBe(1)
    await lie()
    expect(pictures()).toBe(1)
    await stand()
    expect(pictures()).toBe(1)
  })
})

describe('closing it', () => {
  test('with its cross', async () => {
    const { app } = await viewing()
    await press('Close')
    expect(app.path()).toBe('/feed')
  })

  test('takes a screen reader back to the photo it was opened by', async () => {
    await viewing()
    await press('Close')
    await fireEvent.press(page().getByLabelText('Open photo 2 of 3'), { currentTarget: { id: 'the second' } })
    await press('Close')
    await waitFor(() => expect(AccessibilityInfo.sendAccessibilityEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'the second' }), 'focus'))
  })

  test("with Android's back button", async () => {
    const { app } = await viewing()
    await goBack()
    expect(app.path()).toBe('/feed')
  })

  test('by pulling it down, where the finger lifts counts', async () => {
    const { app, finger } = await viewing()
    await finger.drag([200, 300], [200, 380])
    await finger.up(0, [200, 420])
    await settle()
    expect(app.path()).toBe('/feed')
  })

  test('and whoever has pulled one down needs no words about it any more', async () => {
    const hint = () => page().queryByText(/Swipe sideways/, { includeHiddenElements: true })
    const { finger } = await viewing()
    const again = async () => {
      await press('Open photo 1 of 3')
      await frame(FRAME)
      expect(page().getByText('1 of 3')).toBeOnTheScreen()
    }
    expect(hint()).not.toBeNull()
    // A tap beside the photo closes it too: that says nothing of pulling.
    await finger.tap([200, 40])
    await settle()
    await again()
    expect(hint()).not.toBeNull()
    await finger.swipe(MIDDLE, [200, 500])
    await settle()
    await again()
    expect(hint()).toBeNull()
  })

  test('not by pulling it a little: it comes back', async () => {
    const { app, finger } = await viewing()
    await finger.swipe([200, 300], [200, 360])
    await settle()
    expect(app.path()).toBe('/photo')
    expect(await zoom()).toEqual(WHOLE)
  })

  test('with a tap beside the photo, not on it', async () => {
    const { app, finger } = await viewing()
    await finger.tap(MIDDLE)
    await settle()
    expect(app.path()).toBe('/photo')
    // The photo is 400 × 300 in the middle.
    await finger.tap([200, 40])
    await settle()
    expect(app.path()).toBe('/feed')
  })

  test('at once when there is nothing to show', async () => {
    signedInBefore()
    serve()
    const app = await openApp()
    await go('/photo')
    expect(app.path()).toBe('/feed')
  })
})

describe('looking closer', () => {
  const doubleTap = async (finger: ReturnType<typeof hand>, at: Point = MIDDLE) => {
    await finger.tap(at)
    await finger.wait(100)
    await finger.tap(at)
    await settle()
  }

  test('two taps enlarge it, a swipe then moves it instead of turning, two more make it whole', async () => {
    const { finger } = await viewing()
    await doubleTap(finger)
    expect(await zoom()).toEqual({ x: 0, y: 0, scale: 2.5 })
    await finger.swipe([300, 300], [200, 300])
    await settle()
    expect(page().getByText('1 of 3')).toBeOnTheScreen()
    expect(await zoom()).toEqual({ x: -100, y: 0, scale: 2.5 })
    await doubleTap(finger)
    expect(await zoom()).toEqual(WHOLE)
    await finger.swipe([300, 300], [200, 300])
    await settle()
    expect(page().getByText('2 of 3')).toBeOnTheScreen()
  })

  test('two fingers enlarge it, and it stays inside its edges', async () => {
    const { finger } = await viewing()
    await finger.down([100, 300])
    await finger.down([200, 300])
    await finger.move([50, 300], [250, 300])
    expect((await zoom()).scale).toBe(2)
    await finger.up(1)
    await finger.up(0)
    await settle()
    const { x, scale } = await zoom()
    expect(scale).toBe(2)
    expect(Math.abs(x)).toBeLessThanOrEqual(200)
  })

  test('pinched smaller it springs back whole, and stays open', async () => {
    const { app, finger } = await viewing()
    await finger.down([50, 300])
    await finger.down([250, 300])
    await finger.move([120, 300], [180, 300])
    expect((await zoom()).scale).toBeLessThan(1)
    await finger.up(1)
    await finger.up(0)
    await settle()
    expect(await zoom()).toEqual(WHOLE)
    expect(app.path()).toBe('/photo')
  })

  test('two fingers that move together move it', async () => {
    const { finger } = await viewing()
    await doubleTap(finger)
    await finger.down([150, 300])
    await finger.down([250, 300])
    await finger.move([200, 300], [300, 300])
    expect(await zoom()).toEqual({ x: 50, y: 0, scale: 2.5 })
  })

  test('another photo is whole, and so is the first one on coming back', async () => {
    const { finger } = await viewing()
    await doubleTap(finger)
    await turn('increment')
    await settle()
    expect(await zoom()).toEqual(WHOLE)
    await turn('decrement')
    await settle()
    expect(await zoom()).toEqual(WHOLE)
  })

  test('a tap beside an enlarged photo leaves it open', async () => {
    const { app, finger } = await viewing([pictureOf('a', { width: 400, height: 100 })])
    await doubleTap(finger)
    await finger.tap([200, 20])
    await settle()
    expect(app.path()).toBe('/photo')
  })

  test('keeps to its edges when the frame changes', async () => {
    const { finger } = await viewing()
    await doubleTap(finger, [10, 300])
    expect(await zoom()).toEqual({ x: 285, y: 0, scale: 2.5 })
    await frame({ width: 800, height: 300 })
    await settle()
    expect((await zoom()).x).toBeCloseTo(100, 0)
  })

  test('two taps far apart in time, with a move or a pinch between, are not two taps', async () => {
    const { finger } = await viewing()
    await finger.tap(MIDDLE)
    await finger.wait(500)
    await finger.tap(MIDDLE)
    await settle()
    expect(await zoom()).toEqual(WHOLE)

    await finger.tap(MIDDLE)
    await finger.wait(50)
    await finger.swipe(MIDDLE, [210, 300], 40)
    await settle()
    expect(await zoom()).toEqual(WHOLE)

    await finger.tap(MIDDLE)
    await finger.down([150, 300])
    await finger.down([250, 300])
    await finger.up(1)
    await finger.up(0)
    await settle()
    expect(await zoom()).toEqual(WHOLE)
  })

  test('what the system takes away counts for nothing', async () => {
    const { app, finger } = await viewing()
    await finger.drag([300, 300], [100, 300])
    await finger.cancel()
    await settle()
    expect(page().getByText('1 of 3')).toBeOnTheScreen()
    await finger.drag([200, 100], [200, 400])
    await finger.cancel()
    await settle()
    expect(app.path()).toBe('/photo')
  })
})

describe('the photo itself', () => {
  const full = () => page().getByTestId('full photo', { includeHiddenElements: true })

  test('says when it could not be loaded, and loads it again', async () => {
    await viewing([pictureOf('a')])
    await act(async () => full().props.onError({ nativeEvent: { error: 'gone' } }))
    expect(page().getByText("Couldn't load the full-size photo.")).toBeOnTheScreen()
    await press('Try again')
    expect(page().queryByText("Couldn't load the full-size photo.")).toBeNull()
    expect(full()).toBeOnTheScreen()
  })

  test("goes to the phone's own sheet for saving and sharing", async () => {
    await viewing()
    await press('Save or share')
    await waitFor(() => expect(phone.shared()).toEqual([{ name: 'a.webp', content: 'https://pletyvo.net.ua/media/a.webp' }]))
  })

  test('says when that failed, for this photo only', async () => {
    phone.breaks('downloads')
    await viewing()
    await press('Save or share')
    await waitFor(() => expect(page().getByText("Couldn't save the photo.")).toBeOnTheScreen())
    await turn('increment')
    expect(page().queryByText("Couldn't save the photo.")).toBeNull()
  })
})
