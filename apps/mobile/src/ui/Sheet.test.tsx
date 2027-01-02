import { act, fireEvent, screen, userEvent, waitFor, within } from '@testing-library/react-native'
import { useState } from 'react'
import { Platform, StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { PATIENTLY, show } from '../test/show'
import { readerLooks } from './reader'
import { Sheet } from './Sheet'
import { Text } from './Text'

const closed = jest.fn()

function Page({ busy }: { busy?: boolean }) {
  const [open, setOpen] = useState(true)
  return (
    <Sheet
      title="Нова група"
      open={open}
      busy={busy}
      onClose={() => {
        closed()
        setOpen(false)
      }}
    >
      <Text>Назва</Text>
    </Sheet>
  )
}

beforeEach(() => closed.mockClear())
afterEach(() => {
  jest.restoreAllMocks()
  phone.reset()
})

test('keeps a screen reader in it, and leaves it a moment to find its place in the page', async () => {
  await show(<Page />)
  expect(readerLooks()).toBe(true)
  await act(async () => phone.back())
  expect(readerLooks()).toBe(true)
  await waitFor(() => expect(readerLooks()).toBe(false), PATIENTLY)
})

test('shows its title and what is in it while it is open', async () => {
  await show(<Page />)
  expect(screen.getByRole('header', { name: 'Нова група' })).toBeOnTheScreen()
  expect(screen.getByText('Назва')).toBeOnTheScreen()
})

test.each([
  ['ios', true],
  ['android', false],
] as const)('words in it can be selected on an iPhone only: Android would mark them as it opens (%s)', async (system, can) => {
  jest.replaceProperty(Platform, 'OS', system)
  await show(
    <Sheet title="Адреса" open onClose={closed}>
      <Text selectable>https://кордон.укр</Text>
    </Sheet>,
  )
  expect(screen.getByText('https://кордон.укр').props.selectable).toBe(can)
})

test("closes with Android's back button or a swipe, and says so once", async () => {
  await show(<Page />)
  await act(async () => phone.back())
  expect(closed).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Назва')).toBeNull()
})

test('closes with its cross', async () => {
  await show(<Page />)
  await userEvent.press(screen.getByRole('button', { name: 'Close' }))
  expect(closed).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Назва')).toBeNull()
})

test('stays while what was asked in it is under way', async () => {
  await show(<Page busy />)
  await act(async () => phone.back())
  expect(closed).not.toHaveBeenCalled()
  expect(screen.getByText('Назва')).toBeOnTheScreen()
  expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
})

test('costs nothing while it is closed: the system has none ready', async () => {
  await show(
    <Sheet title="Нова група" open={false} onClose={closed}>
      <Text>Назва</Text>
    </Sheet>,
  )
  expect(screen.queryByText('Назва')).toBeNull()
  expect(phone.readySheets()).toBe(0)

  await show(<Page />)
  expect(phone.readySheets()).toBe(1)
  await act(async () => phone.back())
  expect(phone.readySheets()).toBe(0)
})

test('what is in it scrolls in the room that the keyboard leaves, so its title stays', async () => {
  phone.window({ height: 667, top: 20 })
  await show(<Page />)
  const roomOf = () => StyleSheet.flatten(screen.getByTestId('sheet').props.style).maxHeight
  await fireEvent(screen.getByTestId('sheet head'), 'layout', { nativeEvent: { layout: { height: 44 } } })
  expect(roomOf()).toBe(667 * 0.75)

  await act(async () => phone.keyboard(260))
  expect(roomOf()).toBeLessThanOrEqual(667 - 20 - 260 - 44)
  expect(roomOf()).toBeGreaterThan(280)
})

test('the main thing to do in it stays in view under what scrolls, also over the keyboard', async () => {
  phone.window({ height: 667, top: 20 })
  await show(
    <Sheet title="Нова група" open onClose={closed} foot={<Text>Створити</Text>}>
      <Text>Назва</Text>
    </Sheet>,
  )
  expect(within(screen.getByTestId('sheet')).queryByText('Створити')).toBeNull()
  await fireEvent(screen.getByTestId('sheet head'), 'layout', { nativeEvent: { layout: { height: 44 } } })
  await fireEvent(screen.getByTestId('sheet foot'), 'layout', { nativeEvent: { layout: { height: 68 } } })
  await act(async () => phone.keyboard(260))
  expect(StyleSheet.flatten(screen.getByTestId('sheet').props.style).maxHeight).toBeLessThanOrEqual(667 - 20 - 260 - 44 - 68)
})

test('on an iPhone that lies on its side, where the system gives it the whole screen, it begins at the top, in a column', async () => {
  phone.window({ width: 402, height: 874 })
  await show(<Page />)
  const body = () => StyleSheet.flatten(screen.getByTestId('sheet head').parent?.props.style)
  expect(body()).not.toHaveProperty('minHeight')
  await act(async () => phone.window({ width: 874, height: 402, left: 62, right: 62 }))
  expect(body()).toMatchObject({ minHeight: 402 - 40, maxWidth: 640 })
})

test('where the keyboard leaves too little for both, the main thing to do scrolls along with what one writes', async () => {
  phone.window({ width: 874, height: 402, bottom: 21, left: 62, right: 62 })
  await show(
    <Sheet title="Нова група" open onClose={closed} foot={<Text>Створити</Text>}>
      <Text>Назва</Text>
    </Sheet>,
  )
  const together = () => within(screen.getByTestId('sheet')).queryByText('Створити') !== null
  await fireEvent(screen.getByTestId('sheet head'), 'layout', { nativeEvent: { layout: { height: 52 } } })
  await fireEvent(screen.getByTestId('sheet foot'), 'layout', { nativeEvent: { layout: { height: 77 } } })
  expect(together()).toBe(false)

  await act(async () => phone.keyboard(224))
  expect(together()).toBe(true)
  expect(StyleSheet.flatten(screen.getByTestId('sheet').props.style).maxHeight).toBe(402 - 224 - 52 - 40)
  // The whole of it fits above the keyboard: an iPhone would push it up, with its title and the field, off the screen.
  expect(StyleSheet.flatten(screen.getByTestId('sheet head').parent?.props.style).minHeight).toBe(402 - 224 - 40)

  await act(async () => phone.keyboard(0))
  expect(together()).toBe(false)
})
