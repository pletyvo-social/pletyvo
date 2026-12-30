import { act, fireEvent, screen, userEvent } from '@testing-library/react-native'
import { useState } from 'react'
import { StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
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

test('shows its title and what is in it while it is open', async () => {
  await show(<Page />)
  expect(screen.getByRole('header', { name: 'Нова група' })).toBeOnTheScreen()
  expect(screen.getByText('Назва')).toBeOnTheScreen()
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

test('nothing in a closed one is there', async () => {
  await show(
    <Sheet title="Нова група" open={false} onClose={closed}>
      <Text>Назва</Text>
    </Sheet>,
  )
  expect(screen.queryByText('Назва')).toBeNull()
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
