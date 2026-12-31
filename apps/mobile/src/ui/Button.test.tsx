import { screen, userEvent } from '@testing-library/react-native'
import { Platform, StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { fingerRoom, show } from '../test/show'
import { Button, IconButton } from './Button'

const button = (name: string) => screen.getByRole('button', { name })
const styleOf = (name: string) => StyleSheet.flatten(button(name).props.style)

beforeEach(() => phone.reset())
afterEach(() => jest.restoreAllMocks())

test('has a name and does what it says', async () => {
  const save = jest.fn()
  await show(<Button onPress={save}>Зберегти</Button>)
  await userEvent.press(screen.getByRole('button', { name: 'Зберегти' }))
  expect(save).toHaveBeenCalledTimes(1)
})

test('does nothing while it is off or busy, and says so', async () => {
  const send = jest.fn()
  await show(
    <>
      <Button onPress={send} disabled>
        Off
      </Button>
      <Button onPress={send} busy>
        Busy
      </Button>
    </>,
  )
  const off = screen.getByRole('button', { name: 'Off' })
  const busy = screen.getByRole('button', { name: 'Busy' })
  expect(off).toBeDisabled()
  expect(busy).toBeDisabled()
  await userEvent.press(off)
  await userEvent.press(busy)
  expect(send).not.toHaveBeenCalled()
})

test('grows with large text and stays at least 44 points', async () => {
  await show(<Button size="sm">Запросити</Button>)
  const { minHeight, height } = styleOf('Запросити')
  expect(minHeight).toBeGreaterThanOrEqual(44)
  expect(height).toBeUndefined()
  expect(screen.getByText('Запросити').props.numberOfLines).toBeUndefined()
})

test('an icon alone has a name too, and room for a finger', async () => {
  const close = jest.fn()
  await show(<IconButton icon="close" label="Закрити" onPress={close} />)
  await userEvent.press(screen.getByRole('button', { name: 'Закрити' }))
  expect(close).toHaveBeenCalled()
  expect(styleOf('Закрити')).toMatchObject({ minWidth: 44, minHeight: 44 })
})

test.each(['sm', 'md'] as const)('can begin where the text above it does: %s', async (size) => {
  await show(
    <Button variant="quiet" size={size} flush>
      Вступити
    </Button>,
  )
  expect(styleOf('Вступити')).toMatchObject({ alignSelf: 'flex-start', paddingHorizontal: 0, borderWidth: 0 })
  // Also where they take a second line.
  expect(screen.getByText('Вступити')).toHaveStyle({ textAlign: 'left' })
})

test('stands as close to that text as a line of it would, with room for a finger all the same', async () => {
  const join = (
    <Button variant="quiet" size="sm" flush>
      Вступити
    </Button>
  )
  phone.window({ fontScale: 1 })
  await show(join)
  expect(styleOf('Вступити').minHeight).toBe(32)
  expect(fingerRoom(button('Вступити'))).toEqual([16, 44])

  // Larger words need the room themselves.
  phone.window({ fontScale: 2 })
  await screen.rerender(join)
  expect(styleOf('Вступити').minHeight).toBe(44)
  expect(fingerRoom(button('Вступити'))).toEqual([16, 44])
})

test('an icon in a line of small ones is as low as they are, and as wide as it needs to stand apart', async () => {
  phone.window({ fontScale: 1 })
  await show(<IconButton icon="smile" label="Реагувати" size={18} narrow />)
  expect(styleOf('Реагувати')).toMatchObject({ minWidth: 0, minHeight: 32, paddingHorizontal: 9 })
  expect(fingerRoom(button('Реагувати'))[1]).toBe(44)
})

test('an icon at an edge stands in line with it, and a touch beside it counts', async () => {
  phone.window({ fontScale: 1 })
  await show(
    <>
      <IconButton icon="image" label="Photo" edge="start" />
      <IconButton icon="more" label="More" size={20} edge="end" />
    </>,
  )
  expect(styleOf('Photo')).toMatchObject({ minWidth: 33, alignItems: 'flex-start' })
  expect(styleOf('More')).toMatchObject({ minWidth: 32, alignItems: 'flex-end' })
  expect(button('Photo').props.hitSlop).toEqual({ left: 11 })
  expect(button('More').props.hitSlop).toEqual({ right: 12 })
})

test('Android has a word for busy; React Native would say it on iPhones in English', async () => {
  const busy = <Button busy>Надіслати</Button>
  await show(busy)
  expect(screen.getByRole('button')).not.toBeBusy()
  jest.replaceProperty(Platform, 'OS', 'android')
  await screen.rerender(busy)
  expect(screen.getByRole('button')).toBeBusy()
})

test('Google asks for a larger target than Apple', async () => {
  jest.resetModules()
  const phones = require('react-native') as typeof import('react-native')
  jest.replaceProperty(phones.Platform, 'OS', 'android')
  const { TOUCH } = require('../theme/sizes') as typeof import('../theme/sizes')
  expect(TOUCH).toBe(48)
})
