import { screen, userEvent } from '@testing-library/react-native'
import { Platform, StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { fingerRoom, show } from '../test/show'
import { Chip, Chips } from './Chip'

beforeEach(() => phone.reset())
afterEach(() => jest.restoreAllMocks())

const press = { stripes: jest.fn(), music: jest.fn() }
const chips = (
  <Chips>
    <Chip chosen onPress={jest.fn()}>
      Weave
    </Chip>
    <Chip chosen={false} onPress={press.stripes}>
      Stripes
    </Chip>
    <Chip role="checkbox" chosen onPress={press.music}>
      Music
    </Chip>
    <Chip role="checkbox" chosen={false} onPress={jest.fn()}>
      Quote
    </Chip>
  </Chips>
)

test('is one of a row, or a box to tick, which shows that it is', async () => {
  await show(chips)
  expect(screen.getByRole('button', { name: 'Weave' })).toBeSelected()
  const stripes = screen.getByRole('button', { name: 'Stripes' })
  expect(stripes).not.toBeSelected()
  await userEvent.press(stripes)
  expect(press.stripes).toHaveBeenCalled()

  const music = screen.getByRole('switch', { name: 'Music' })
  expect(music).toBeChecked()
  await userEvent.press(music)
  expect(press.music).toHaveBeenCalled()
  expect(screen.getByRole('switch', { name: 'Quote' })).not.toBeChecked()
  // By more than its colour, which not everyone sees.
  const ticks = (part: typeof music) => part.queryAll(({ type }) => type === 'RNSVGSvgView').length
  expect([music, screen.getByRole('switch', { name: 'Quote' })].map(ticks)).toEqual([1, 0])
})

test('is what Android calls it', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  await show(chips)
  expect(screen.getByRole('radio', { name: 'Weave' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Music' })).toBeChecked()
})

test('is lower than a finger needs, which finds it all the same', async () => {
  phone.window({ fontScale: 1 })
  await show(chips)
  const weave = screen.getByRole('button', { name: 'Weave' })
  expect(StyleSheet.flatten(weave.props.style).minHeight).toBeLessThan(44)
  expect(fingerRoom(weave)[1]).toBeGreaterThanOrEqual(44)
})
