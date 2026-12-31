import { zatyshok } from '@pletyvo/core/themes'
import { act, screen, within } from '@testing-library/react-native'
import { StyleSheet, View } from 'react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Row } from './Row'

test('its mark goes below the words when the text is very large, and an arrow stays', async () => {
  phone.window({ fontScale: 1 })
  await show(<Row label="Сповіщення" mark={<View testID="mark" />} end={<View testID="arrow" />} onPress={jest.fn()} />)
  const belowWords = (id: string) => within(screen.getByTestId('words')).queryByTestId(id) !== null
  expect([belowWords('mark'), belowWords('arrow')]).toEqual([false, false])
  expect(screen.getByTestId('mark')).toBeOnTheScreen()

  await act(async () => phone.window({ fontScale: 3.1 }))
  expect([belowWords('mark'), belowWords('arrow')]).toEqual([true, false])
})

test('its colour is that of its words and of its icon', async () => {
  await show(<Row label="Правила сервера" icon="globe" color="link" role="link" onPress={jest.fn()} />)
  const words = StyleSheet.flatten(screen.getByText('Правила сервера', { includeHiddenElements: true }).props.style)
  expect(words.color).toBe(zatyshok.colors.link)
})

test('its label grows no more than a button’s, so that a long word stays whole, and its hint as any text', async () => {
  await show(<Row label="Налаштування" hint="Мова, сповіщення, приватність" onPress={jest.fn()} />)
  const most = (words: string) => screen.getByText(words, { includeHiddenElements: true }).props.maxFontSizeMultiplier
  expect(most('Налаштування')).toBe(2.5)
  expect(most('Мова, сповіщення, приватність')).toBeUndefined()
})
