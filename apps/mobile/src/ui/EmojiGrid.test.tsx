import { fireEvent, screen } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import '../device/platform'
import { phone } from '../test/phone'
import { readerAt, scrolledTo, scrollList, show } from '../test/show'
import { EmojiGrid } from './EmojiGrid'

beforeEach(() => {
  phone.reset()
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

const button = (name: string) => screen.getByRole('button', { name })
const search = (label = 'Search emoji') => screen.getByLabelText(label)
/** What is picked from and where, in its order. */
const cells = () =>
  screen
    .queryAllByTestId('emoji')
    .map((each) => ({ name: each.props.accessibilityLabel as string, ...(StyleSheet.flatten(each.parent!.props.style) as { top: number; left: number }) }))
    .toSorted((a, b) => a.top - b.top || a.left - b.left)
const offered = () => cells().map(({ name }) => name)

test('opens on the smileys, and hands over the one that is tapped', async () => {
  const onPick = jest.fn()
  await show(<EmojiGrid onPick={onPick} />)
  expect(button('Smileys and emotion')).toBeSelected()
  expect(offered().slice(0, 2)).toEqual(['grinning face', 'grinning face with big eyes'])
  await fireEvent.press(button('grinning face with big eyes'))
  expect(onPick).toHaveBeenCalledWith('😃')
})

test('names them in the phone’s language, and finds them by English words too', async () => {
  await show(<EmojiGrid onPick={() => undefined} />, 'uk')
  expect(button('Смайли та емоції')).toBeSelected()
  await fireEvent.changeText(search('Шукати емодзі'), 'черепаха')
  expect(offered()).toEqual(['черепаха'])
  await fireEvent.changeText(search('Шукати емодзі'), 'turtle')
  expect(offered()).toEqual(['черепаха'])
})

test('opens a group at its top, and none is marked while something is looked for', async () => {
  await show(<EmojiGrid onPick={() => undefined} />)
  const grid = screen.getByTestId('emoji grid')
  await scrollList(500, grid)
  scrolledTo()
  await fireEvent.press(button('Food and drink'))
  expect(button('Food and drink')).toBeSelected()
  expect(button('Smileys and emotion')).not.toBeSelected()
  expect(scrolledTo()).toEqual([0])
  await scrollList(0, grid)
  expect(offered()[0]).toBe('grapes')
  await fireEvent.changeText(search(), 'turtle')
  expect(button('Food and drink')).not.toBeSelected()
})

test('says when there is none', async () => {
  await show(<EmojiGrid onPick={() => undefined} />)
  await fireEvent.changeText(search(), 'qwerty')
  expect(screen.getByText('No emoji found.')).toBeOnTheScreen()
  await fireEvent.press(button('Recent'))
  expect(search().props.value).toBe('')
  expect(screen.getByText('The emoji you pick will show here.')).toBeOnTheScreen()
})

test('opens on the recent ones once they fill a row: a few would leave the grid all but empty', async () => {
  await show(<EmojiGrid onPick={() => undefined} />)
  const first = offered().slice(0, 7)
  for (const name of first.slice(0, 6)) await fireEvent.press(button(name))
  await screen.unmount()

  await show(<EmojiGrid onPick={() => undefined} />)
  expect(button('Smileys and emotion')).toBeSelected()
  await fireEvent.press(button(first[6]!))
  await screen.unmount()

  await show(<EmojiGrid onPick={() => undefined} />)
  expect(button('Recent')).toBeSelected()
  expect(offered()).toEqual(first.toReversed())
})

test('keeps the recent ones in their places under the finger', async () => {
  await show(<EmojiGrid onPick={() => undefined} />)
  await fireEvent.press(button('grinning face'))
  await fireEvent.press(button('grinning face with big eyes'))
  await fireEvent.press(button('Recent'))
  expect(offered()).toEqual(['grinning face with big eyes', 'grinning face'])
  await fireEvent.press(button('grinning face'))
  expect(offered()).toEqual(['grinning face with big eyes', 'grinning face'])
})

test('gives hands the skin tone that was chosen, from then on', async () => {
  const onPick = jest.fn()
  await show(<EmojiGrid onPick={onPick} />)
  expect(screen.queryByRole('radiogroup')).toBeNull()
  await fireEvent.press(button('Skin tone'))
  await fireEvent.press(screen.getByLabelText('Dark skin tone'))
  expect(screen.queryByLabelText('Dark skin tone')).toBeNull()
  await fireEvent.press(button('People and body'))
  await fireEvent.press(button('waving hand'))
  expect(onPick).toHaveBeenCalledWith('👋🏿')
  await screen.unmount()
  await show(<EmojiGrid onPick={onPick} />)
  await fireEvent.press(button('Skin tone'))
  expect(screen.getByLabelText('Dark skin tone')).toBeSelected()
})

test('leads a screen reader on where a button has gone: a tone, or the cross in the search', async () => {
  await show(<EmojiGrid onPick={() => undefined} />)
  await fireEvent.press(button('Skin tone'))
  await fireEvent.press(screen.getByLabelText('Dark skin tone'))
  await readerAt('Skin tone')
  await fireEvent.changeText(search(), 'turtle')
  await fireEvent.press(button('Clear'))
  expect(search().props.value).toBe('')
  await readerAt('Search emoji')
})

test.each([
  [1, 370, 8],
  [1, 296, 6],
  [1.75, 370, 4],
])('has as many beside each other as fingers can tell apart: text of %d, %d points wide', async (fontScale, width, across) => {
  phone.window({ fontScale })
  await show(<EmojiGrid onPick={() => undefined} />)
  await fireEvent(screen.getByTestId('emoji grid'), 'layout', { nativeEvent: { layout: { width, height: 232, x: 0, y: 0 } } })
  expect(cells().filter(({ top }) => top === 0)).toHaveLength(across)
})
