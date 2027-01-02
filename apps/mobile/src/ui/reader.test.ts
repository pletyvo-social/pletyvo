import { act } from '@testing-library/react-native'
import { type HostInstance, Platform } from 'react-native'
import { phone } from '../test/phone'
import { readerLed, readerTold } from '../test/show'
import { leadReader, pageCovered, readerIsOn, readerLooks, watchReader } from './reader'

/** A part with this name, as the phone has it once it is drawn. */
const part = (accessibilityLabel: string) => ({ props: { accessibilityLabel } }) as unknown as HostInstance
const frame = () => act(async () => jest.advanceTimersToNextTimer())
const after = (ms: number) => act(async () => jest.advanceTimersByTime(ms))

let tests = 0
beforeEach(() => {
  // Each begins a minute after the last: what has just left the page there is long gone here.
  jest.useFakeTimers({ now: Date.now() + ++tests * 60_000 })
  phone.reset()
})
afterEach(async () => {
  await after(5_000)
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('a screen reader', () => {
  test('goes on from another part once the phone has drawn what came with it', async () => {
    leadReader(() => part('Field'))
    // An Android may have begun this frame before it was told of the part.
    await frame()
    expect(readerLed()).toEqual([])
    await frame()
    expect(readerLed()).toEqual(['Field'])
  })

  test('is led to the last of several', async () => {
    leadReader(() => part('Field'))
    leadReader(() => part('Photo'))
    await after(1_000)
    expect(readerLed()).toEqual(['Photo'])
  })

  test('is told what has come of it, once it is there', async () => {
    leadReader(() => part('Post'), 'Deleted.')
    await frame()
    expect(readerTold()).toEqual([])
    await frame()
    expect(readerLed()).toEqual(['Post'])
    expect(readerTold()).toEqual(['Deleted.'])
    pageCovered(true)
    pageCovered(false)
    await after(5_000)
    expect(readerTold()).toEqual(['Deleted.'])
  })

  test('is told it also when nothing is left to go on from, once the question has left the page', async () => {
    pageCovered(true)
    leadReader(null, 'Deleted.')
    await after(5_000)
    pageCovered(false)
    await after(1_200)
    expect(readerTold()).toEqual([])
    await after(200)
    expect(readerTold()).toEqual(['Deleted.'])
    expect(readerLed()).toEqual([])
  })

  test('waits for a part that a list draws a little later', async () => {
    let drawn: HostInstance | null = null
    leadReader(() => drawn)
    await after(20)
    drawn = part('Post')
    expect(readerLed()).toEqual([])
    await after(20)
    expect(readerLed()).toEqual(['Post'])
  })

  test('stays where it is when that part never comes', async () => {
    let drawn: HostInstance | null = null
    leadReader(() => drawn)
    await after(5_000)
    drawn = part('Post')
    await after(5_000)
    expect(readerLed()).toEqual([])
  })

  test('is led once it has looked for its own place, after a sheet or a question', async () => {
    await after(2_000)
    expect(readerLooks()).toBe(false)
    pageCovered(false)
    expect(readerLooks()).toBe(true)
    leadReader(() => part('Field'))
    await after(1_250)
    expect(readerLed()).toEqual([])
    await after(100)
    expect(readerLed()).toEqual(['Field'])
    expect(readerLooks()).toBe(false)
  })
})

test('within a sheet a screen reader is led at once: only the page under it waits', async () => {
  pageCovered(true)
  leadReader(() => part('Search'), '', true)
  await frame()
  await frame()
  expect(readerLed()).toEqual(['Search'])
  pageCovered(false)
})

describe('an Android', () => {
  let stop = () => {}
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android')
    stop = watchReader()
  })
  afterEach(() => stop())

  test('tells when a window comes over the page: a screen reader is led there after it has gone', async () => {
    await phone.covers(true)
    expect(readerLooks()).toBe(true)
    leadReader(() => part('Field'))
    await after(5_000)
    expect(readerLed()).toEqual([])
    await phone.covers(false)
    await after(1_250)
    expect(readerLed()).toEqual([])
    await after(100)
    expect(readerLed()).toEqual(['Field'])
  })

  test('leads nobody out of a window that has just come', async () => {
    leadReader(() => part('Field'))
    await phone.covers(true)
    await after(5_000)
    expect(readerLed()).toEqual([])
    await phone.covers(false)
    await after(1_350)
    expect(readerLed()).toEqual(['Field'])
  })

  test('has a sheet that says it has closed a moment before its window goes', async () => {
    await phone.covers(true)
    pageCovered(false)
    leadReader(() => part('Field'))
    await after(300)
    await phone.covers(false)
    await after(1_200)
    expect(readerLed()).toEqual([])
    await after(150)
    expect(readerLed()).toEqual(['Field'])
  })

  test('has a question follow a menu without a word: the page is free only once that has gone too', async () => {
    await phone.covers(true)
    pageCovered(true)
    // The menu has closed, and the question has come to the front in its place.
    pageCovered(false)
    await after(5_000)
    expect(readerLooks()).toBe(true)
    leadReader(() => part('Next photo'))
    await after(200)
    expect(readerLed()).toEqual([])
    await phone.covers(false)
    await after(1_250)
    expect(readerLed()).toEqual([])
    await after(100)
    expect(readerLed()).toEqual(['Next photo'])
  })

  test('takes longer to put a screen reader back after a screen of another app: the photo picker, the camera', async () => {
    await phone.puts('background')
    await phone.covers(true)
    await phone.puts('active')
    await phone.covers(false)
    leadReader(() => part('Photo'))
    await after(1_950)
    expect(readerLed()).toEqual([])
    await after(100)
    expect(readerLed()).toEqual(['Photo'])
    // After a sheet it is as quick as ever.
    await phone.covers(true)
    await phone.covers(false)
    leadReader(() => part('Field'))
    await after(1_350)
    expect(readerLed()).toEqual(['Photo', 'Field'])
  })

  test('is asked no longer once the app has been taken down', async () => {
    await phone.covers(true)
    stop()
    leadReader(() => part('Field'))
    await after(2_000)
    expect(readerLed()).toEqual(['Field'])
  })
})

// An iPhone does not tell of windows, and is not asked.
test('says whether a screen reader is on, also when that changes', async () => {
  await phone.reads(true)
  const stop = watchReader()
  await after(0)
  expect(readerIsOn()).toBe(true)
  await phone.reads(false)
  expect(readerIsOn()).toBe(false)
  stop()
  await phone.reads(true)
  expect(readerIsOn()).toBe(false)
})
