import { screen, userEvent } from '@testing-library/react-native'
import { Platform, StyleSheet } from 'react-native'
import { show } from '../test/show'
import { Button, IconButton } from './Button'

const styleOf = (name: string) => StyleSheet.flatten(screen.getByRole('button', { name }).props.style)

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
