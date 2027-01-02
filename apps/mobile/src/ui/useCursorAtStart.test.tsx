import { act, screen, waitFor } from '@testing-library/react-native'
import { Platform, TextInput } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { phone } from '../test/phone'
import { cursorsPut, PATIENTLY, readerLed, show } from '../test/show'
import { watchReader } from './reader'
import { InSheet } from './Text'
import { TextField } from './TextField'
import { WriteField } from './WriteField'

const keyboardAsked = jest.mocked(KeyboardController.setFocusTo)
beforeEach(() => {
  phone.reset()
  keyboardAsked.mockClear()
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const written = (autoFocus: boolean) => <WriteField label="Words" value="" onChangeText={() => undefined} autoFocus={autoFocus} />
const labelled = (autoFocus: boolean) => <TextField label="Words" autoFocus={autoFocus} />

describe.each([
  ['WriteField', written],
  ['TextField', labelled],
])('the cursor in a %s', (_, field) => {
  test('comes once the field is in its place', async () => {
    jest.useFakeTimers()
    await show(field(true))
    // React Native's own way comes too early.
    expect(screen.getByLabelText('Words').props.autoFocus).toBeUndefined()
    // An Android may have begun this frame before it was told of the field.
    await act(async () => jest.advanceTimersToNextTimer())
    expect(TextInput.prototype.focus).not.toHaveBeenCalled()
    await act(async () => jest.advanceTimersToNextTimer())
    expect(TextInput.prototype.focus).toHaveBeenCalledTimes(1)
  })

  test('comes only where it is wanted from the start', async () => {
    await show(field(false))
    expect(await cursorsPut()).toEqual([])
    await screen.rerender(field(true))
    expect(await cursorsPut()).toEqual([])
  })

  test('does not come once the field has gone again', async () => {
    jest.useFakeTimers()
    await show(field(true))
    await screen.unmount()
    expect(await cursorsPut()).toEqual([])
  })
})

describe('the keyboard of an Android', () => {
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', 'android'))

  test('is asked for again once the sheet that was closing is no longer in front', async () => {
    await show(written(true))
    await cursorsPut()
    expect(keyboardAsked).not.toHaveBeenCalled()
    await phone.covers(false)
    expect(keyboardAsked.mock.calls).toEqual([['current']])

    await phone.covers(true)
    await phone.covers(false)
    expect(keyboardAsked).toHaveBeenCalledTimes(1)
  })

  test('stays as the person left it when a sheet comes and goes later', async () => {
    await show(written(true))
    await cursorsPut()
    await phone.covers(true)
    await phone.covers(false)
    expect(keyboardAsked).not.toHaveBeenCalled()
  })

  test('is not asked for by a field that has gone', async () => {
    await show(written(true))
    await cursorsPut()
    await screen.unmount()
    await phone.covers(false)
    expect(keyboardAsked).not.toHaveBeenCalled()
  })
})

describe('a field in a sheet', () => {
  const inSheet = <InSheet value={true}>{written(true)}</InSheet>
  const frames = async () => {
    await act(async () => jest.advanceTimersToNextTimer())
    await act(async () => jest.advanceTimersToNextTimer())
  }

  test('gets the cursor on an Android once the sheet is in its place: before that no keyboard opens for it', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    jest.useFakeTimers()
    await show(inSheet)
    await frames()
    await act(async () => jest.advanceTimersByTime(200))
    expect(TextInput.prototype.focus).not.toHaveBeenCalled()
    await act(async () => jest.advanceTimersByTime(100))
    expect(TextInput.prototype.focus).toHaveBeenCalledTimes(1)
    // What the page under it had the cursor in is no business of the sheet.
    await phone.covers(false)
    expect(keyboardAsked).not.toHaveBeenCalled()
  })

  test('gets none once it has gone again', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    jest.useFakeTimers()
    await show(inSheet)
    await frames()
    await screen.unmount()
    await act(async () => jest.advanceTimersByTime(1000))
    expect(TextInput.prototype.focus).not.toHaveBeenCalled()
  })

  test('gets it at once on an iPhone', async () => {
    jest.useFakeTimers()
    await show(inSheet)
    await frames()
    expect(TextInput.prototype.focus).toHaveBeenCalledTimes(1)
  })
})

describe('a screen reader', () => {
  let stop = () => {}
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android')
    stop = watchReader()
  })
  afterEach(() => stop())

  test('follows the cursor by itself', async () => {
    await show(written(true))
    expect(await cursorsPut()).toEqual(['Words'])
    await cursorsPut()
    expect(readerLed()).toEqual([])
  })

  test('is led to the one in a sheet while that is open', async () => {
    await phone.covers(true)
    await show(<InSheet value={true}>{written(true)}</InSheet>)
    await waitFor(() => expect(readerLed()).toEqual(['Words']), PATIENTLY)
  })

  test('is led to it once a sheet has gone: by itself it goes back to where it was', async () => {
    await phone.covers(true)
    await show(written(true))
    await cursorsPut()
    expect(readerLed()).toEqual([])
    await phone.covers(false)
    await waitFor(() => expect(readerLed()).toEqual(['Words']), PATIENTLY)
  })
})
