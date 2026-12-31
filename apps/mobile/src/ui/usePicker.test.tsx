import { clearSession, signedIn } from '@pletyvo/api-client/session'
import type { Sticker } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { useRef, useState } from 'react'
import { BackHandler, Platform } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { create } from 'zustand'
import '../device/platform'
import { showPage } from '../test/page'
import { phone } from '../test/phone'
import { later, serve, tokensFor } from '../test/server'
import { cursorsPut, PATIENTLY, readerAt, readerLed, scrolledTo } from '../test/show'
import { PageScroll } from './PageScroll'
import { usePicker } from './usePicker'
import { WriteField, type Writing } from './WriteField'

beforeEach(() => {
  phone.reset()
  scrolledTo()
  useGiven.setState({}, true)
  signedIn(tokensFor('olena'))
})
afterEach(async () => {
  jest.restoreAllMocks()
  await act(async () => clearSession())
})

const cat: Sticker = { id: 'tom', packId: 'cats', url: 'https://pletyvo.net.ua/t.webp', smallUrl: 'https://pletyvo.net.ua/s.webp', caption: 'Tom' }
const cats = { limit: 20, packs: [{ id: 'cats', name: 'Cats', stickers: [cat] }] }

type Given = { onSticker?: (sticker: Sticker) => void; disabled?: boolean }
const useGiven = create<Given>(() => ({}))
function Form() {
  const [text, setText] = useState('Hello')
  const field = useRef<Writing>(null)
  const { button, dock, close } = usePicker({ field, ...useGiven() })
  return (
    <>
      <WriteField ref={field} label="Words" value={text} onChangeText={setText} onFocus={close} />
      {button}
      {dock}
    </>
  )
}

const words = () => screen.getByLabelText('Words')
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }))
const isOpen = () => screen.queryByTestId('picker') !== null

test('opens in place of the keyboard, and emoji go in at the cursor, one after another', async () => {
  await showPage(<Form />)
  expect(isOpen()).toBe(false)
  await fireEvent(words(), 'selectionChange', { nativeEvent: { selection: { start: 0, end: 0 } } })
  await press('Emoji')
  expect(KeyboardController.dismiss).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Emoji' })).toHaveAccessibilityValue({ text: 'expanded' })
  // With a hardware keyboard an Android goes to the top of the page once the field has lost the cursor.
  await readerAt('Emoji')
  await press('grinning face')
  await press('grinning face with big eyes')
  expect(words().props.value).toBe('😀😃Hello')
  expect(isOpen()).toBe(true)
})

test('is brought into view once the keyboard has gone, not while that still covers the page', async () => {
  await showPage(
    <PageScroll>
      <Form />
    </PageScroll>,
  )
  await act(async () => phone.keyboard(300))
  const gone = later<void>()
  jest.mocked(KeyboardController.dismiss).mockReturnValueOnce(gone.answer())
  await press('Emoji')
  await fireEvent(screen.getByTestId('picker'), 'layout')
  expect(scrolledTo()).toEqual([])
  await act(async () => {
    phone.keyboard(0)
    gone.come()
  })
  expect(scrolledTo()).toHaveLength(1)
})

test('gives its place back to the keyboard at a second press, and when one goes on writing', async () => {
  await showPage(<Form />)
  await press('Emoji')
  await cursorsPut()
  await press('Emoji')
  expect(isOpen()).toBe(false)
  expect(await cursorsPut()).toEqual(['Words'])
  await press('Emoji')
  await fireEvent(words(), 'focus')
  expect(isOpen()).toBe(false)
})

test('offers stickers beside emoji, remembers which of them was open, and closes with the sticker that is sent', async () => {
  serve({ 'GET /stickers/picker': cats })
  const onSticker = jest.fn()
  useGiven.setState({ onSticker })
  await showPage(<Form />)
  await press('Emoji and stickers')
  await readerAt('Emoji and stickers')
  expect(screen.getByRole('button', { name: 'Emoji' })).toBeSelected()
  await press('Stickers')
  await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
  expect(onSticker).toHaveBeenCalledWith(cat)
  expect(isOpen()).toBe(false)
  // What it pressed has gone with the dock.
  await waitFor(() => expect(readerLed()).toEqual(['Emoji and stickers', 'Emoji and stickers']), PATIENTLY)
  await press('Emoji and stickers')
  expect(screen.getByRole('button', { name: 'Stickers' })).toBeSelected()
  expect(await screen.findByRole('button', { name: 'Tom' })).toBeOnTheScreen()
})

test('opens with what was open last, in whichever form that was', async () => {
  serve({ 'GET /stickers/picker': cats })
  useGiven.setState({ onSticker: () => undefined })
  await showPage(
    <>
      <Form />
      <Form />
    </>,
  )
  const toggle = (which: number) => fireEvent.press(screen.getAllByRole('button', { name: 'Emoji and stickers' })[which]!)
  await toggle(0)
  await press('Stickers')
  await toggle(0)
  await toggle(1)
  expect(screen.getByRole('button', { name: 'Stickers' })).toBeSelected()
})

test('has emoji alone once a photo is there: a sticker goes without one', async () => {
  serve({ 'GET /stickers/picker': cats })
  useGiven.setState({ onSticker: () => undefined })
  await showPage(<Form />)
  await press('Emoji and stickers')
  await press('Stickers')
  await act(async () => useGiven.setState({}, true))
  expect(screen.getByRole('button', { name: 'grinning face' })).toBeOnTheScreen()
  expect(screen.queryByRole('button', { name: 'Stickers' })).toBeNull()
})

test('closes when what was written is being sent', async () => {
  await showPage(<Form />)
  await press('Emoji')
  await act(async () => useGiven.setState({ disabled: true }))
  expect(isOpen()).toBe(false)
  expect(screen.getByRole('button', { name: 'Emoji' })).toBeDisabled()
  await act(async () => useGiven.setState({ disabled: false }))
  expect(isOpen()).toBe(false)
})

test('closes with Android’s back button before the page does', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  const added = jest.spyOn(BackHandler, 'addEventListener')
  await showPage(<Form />)
  const before = added.mock.calls.length
  await press('Emoji')
  const [, pressed] = added.mock.calls.slice(before).at(-1)!
  let taken: boolean | null | undefined
  await act(async () => {
    taken = pressed({} as never)
  })
  expect(taken).toBe(true)
  expect(isOpen()).toBe(false)
})
