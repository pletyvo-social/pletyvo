import { act, fireEvent, screen } from '@testing-library/react-native'
import { useRef } from 'react'
import { Platform, Pressable, ScrollView, View, type ViewInstance } from 'react-native'
import { phone } from '../test/phone'
import { end, scrolledTo, show } from '../test/show'
import { PageScroll, useInView, useReveal, useRoomBelow } from './PageScroll'
import { watchReader } from './reader'
import { InTab } from './sides'

beforeEach(() => {
  phone.reset()
  phone.window({ bottom: 49, fontScale: 1 })
  scrolledTo()
})

/** On the phone's screen: `top` points down, `height` high. */
const at = (top: number, height: number) => (part: ViewInstance | null) => {
  if (part) part.measureInWindow = (tell) => tell(0, top, 300, height)
}

function Page({ top, height, where }: { top: number; height: number; where?: 'nearest' | 'middle' }) {
  return (
    <PageScroll testID="page" ref={at(100, 700) as never}>
      <Part top={top} height={height} where={where} />
    </PageScroll>
  )
}
function Part({ top, height, where }: { top: number; height: number; where?: 'nearest' | 'middle' }) {
  const part = useRef<ViewInstance>(null)
  const reveal = useReveal()
  const askForRoom = useRoomBelow(250)
  return (
    <>
      <View
        ref={(own) => {
          at(top, height)(own)
          part.current = own
        }}
      />
      <Pressable testID="show it" onPress={() => reveal(part.current, where)} />
      <Pressable testID="write" onPress={() => askForRoom(true)} />
      <Pressable testID="stop" onPress={() => askForRoom(false)} />
    </>
  )
}

const page = () => screen.getByTestId('page')
const scrolled = (y: number) =>
  fireEvent.scroll(page(), { nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 300, height: 4000 }, layoutMeasurement: { width: 300, height: 700 } } })

test.each([
  // The page is seen from 100 down to 751, under which are the tabs, and leaves 12 around what it shows.
  ['down to one below, no further than its end', 700, 100, 261],
  ['down to a tall one, no further than its beginning', 700, 900, 788],
  ['up to one above', 40, 50, 128],
])('scrolls %s', async (_, top, height, to) => {
  await show(<Page top={top} height={height} />)
  await scrolled(200)
  await fireEvent.press(screen.getByTestId('show it'))
  expect(scrolledTo()).toEqual([to])
})

describe.each([
  // An iPhone has its tabs over the end of a page, and counts them in.
  ['ios', true, 83],
  ['ios', false, 83],
  // Android has the page end above its tabs, and tells of the bar under those.
  ['android', true, 0],
  ['android', false, 83],
] as const)('on %s, in a tab: %s', (system, tab, covered) => {
  afterEach(() => jest.restoreAllMocks())

  test('the page ends clear of what lies over it, also when it scrolls by itself', async () => {
    jest.replaceProperty(Platform, 'OS', system)
    phone.window({ bottom: 83 })
    await show(
      <InTab value={tab}>
        <PageScroll testID="page" ref={at(100, 700) as never} contentContainerStyle={{ gap: 10, paddingBottom: 24 }}>
          <Part top={700} height={100} />
        </PageScroll>
      </InTab>,
    )
    expect(end()).toBe(24 + covered)
    // The system would add as much, of which nobody tells what scrolls the page.
    expect(page().props.contentInsetAdjustmentBehavior).toBe('never')
    await fireEvent.press(screen.getByTestId('show it'))
    expect(scrolledTo()).toEqual([covered + 12])
  })
})

test('stays where it is when all of it is in view', async () => {
  await show(<Page top={300} height={100} />)
  await fireEvent.press(screen.getByTestId('show it'))
  expect(scrolledTo()).toEqual([])
})

test('glides there, but not under a screen reader: that would go on from what glides by', async () => {
  const stop = watchReader()
  const glides = () => jest.mocked<(to: { animated?: boolean }) => void>(ScrollView.prototype.scrollTo).mock.lastCall?.[0].animated
  await show(<Page top={700} height={100} />)
  await fireEvent.press(screen.getByTestId('show it'))
  expect(glides()).toBe(true)
  await phone.reads(true)
  await fireEvent.press(screen.getByTestId('show it'))
  expect(glides()).toBe(false)
  await phone.reads(false)
  stop()
})

test('brings it to the middle', async () => {
  await show(<Page top={600} height={100} where="middle" />)
  await fireEvent.press(screen.getByTestId('show it'))
  expect(scrolledTo()).toEqual([224.5])
})

test('keeps more than the row under a field above the keyboard, where a field has more under it', async () => {
  await show(<Page top={300} height={100} />)
  const usual = page().props.bottomOffset
  await fireEvent.press(screen.getByTestId('write'))
  expect(page().props.bottomOffset).toBe(250)
  await fireEvent.press(screen.getByTestId('stop'))
  expect(page().props.bottomOffset).toBe(usual)
})

test('keeps more room above the keyboard where the text is larger', async () => {
  await show(<Page top={300} height={100} />)
  const usual = page().props.bottomOffset
  await act(async () => phone.window({ fontScale: 1.5 }))
  expect(page().props.bottomOffset).toBe(usual * 1.5)
})

test('shows the line one writes first, where a phone on its side leaves little above the keyboard', async () => {
  phone.window({ height: 402 })
  // The page begins at 100.
  await show(<Page top={120} height={40} />)
  await act(async () => phone.keyboard(200))
  expect(page().props.bottomOffset).toBe(102 - 36)
  // Upright again.
  await act(async () => phone.keyboard(0))
  await act(async () => phone.window({ height: 874 }))
  await act(async () => phone.keyboard(330))
  expect(page().props.bottomOffset).toBe(110)
})

test('is as before when such a field goes while one writes in it', async () => {
  const drawn = (withField: boolean) => (
    <PageScroll testID="page">{withField && <Part top={300} height={100} />}</PageScroll>
  )
  await show(drawn(false))
  const usual = page().props.bottomOffset
  await screen.rerender(drawn(true))
  await fireEvent.press(screen.getByTestId('write'))
  expect(page().props.bottomOffset).toBe(250)
  await screen.rerender(drawn(false))
  expect(page().props.bottomOffset).toBe(usual)
})

describe('a part that is kept in view', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  const followed = jest.fn()
  function Growing({ count }: { count: number }) {
    const { inView, follow } = useInView(count)
    return (
      <>
        <View testID="growing" {...inView} />
        <Pressable testID="follow" onPress={() => follow(followed)} />
      </>
    )
  }
  const drawn = (count: number) => (
    <PageScroll>
      <Growing count={count} />
    </PageScroll>
  )
  const grow = () => fireEvent(screen.getByTestId('growing'), 'layout')
  const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms))

  test('is shown as it grows, for a moment after it was asked for', async () => {
    await show(drawn(0))
    await grow()
    expect(scrolledTo()).toEqual([])
    await fireEvent.press(screen.getByTestId('follow'))
    await grow()
    await grow()
    expect(scrolledTo()).toHaveLength(2)
    await wait(600)
    await grow()
    expect(scrolledTo()).toEqual([])
  })

  test('is shown also when a busy phone takes its time to draw what came', async () => {
    await show(drawn(0))
    await fireEvent.press(screen.getByTestId('follow'))
    await wait(1_500)
    await grow()
    await wait(500)
    await grow()
    expect(scrolledTo()).toHaveLength(2)
    await wait(100)
    await grow()
    expect(scrolledTo()).toEqual([])
  })

  test('says once when the page has gone along', async () => {
    followed.mockClear()
    await show(drawn(0))
    await fireEvent.press(screen.getByTestId('follow'))
    expect(followed).not.toHaveBeenCalled()
    await grow()
    await grow()
    expect(followed).toHaveBeenCalledTimes(1)
  })

  test('is left alone when nothing has come into it for long', async () => {
    await show(drawn(0))
    await fireEvent.press(screen.getByTestId('follow'))
    await wait(3_000)
    await grow()
    expect(scrolledTo()).toEqual([])
  })

  test('is shown when there is more in it, not when there is less', async () => {
    await show(drawn(1))
    await grow()
    expect(scrolledTo()).toEqual([])
    await screen.rerender(drawn(2))
    await grow()
    expect(scrolledTo()).toHaveLength(1)
    await wait(600)
    await screen.rerender(drawn(1))
    await grow()
    expect(scrolledTo()).toEqual([])
  })
})
