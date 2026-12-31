import { zatyshok } from '@pletyvo/core/themes'
import { screen } from '@testing-library/react-native'
import { show } from '../test/show'
import { LiveText, Text } from './Text'

test('grows with the text size of the phone', async () => {
  await show(<Text>Привіт</Text>)
  const { allowFontScaling, maxFontSizeMultiplier } = screen.getByText('Привіт').props
  expect([allowFontScaling, maxFontSizeMultiplier]).toEqual([undefined, undefined])
})

test('a heading grows less than what one reads, so that a long word still fits', async () => {
  await show(
    <>
      <Text size="heading">соцмережа</Text>
      <Text size="big">Налаштування</Text>
      <Text size="title">Повідомлення</Text>
    </>,
  )
  const most = (words: string) => screen.getByText(words).props.maxFontSizeMultiplier as number
  // At the largest size there is, body is 3.1 times its own: 47 points.
  expect(20 * most('соцмережа')).toBeGreaterThan(47)
  expect(20 * most('соцмережа')).toBeLessThan(56)
  expect(24 * most('Налаштування')).toBeGreaterThan(20 * most('соцмережа'))
  expect(24 * most('Налаштування')).toBeLessThan(56)
  // A sheet has its cross beside its title.
  expect(17 * most('Повідомлення')).toBeLessThan(38)
})

test('a part of a line keeps the size and colour of the line, unless it says otherwise', async () => {
  await show(
    <Text size="small" tone="muted">
      Від <Text weight="strong">Олени</Text> <Text tone="link">сьогодні</Text>
    </Text>,
  )
  expect(screen.getByText('Олени')).toHaveStyle({ fontWeight: '600' })
  expect(screen.getByText('Олени')).not.toHaveStyle({ color: zatyshok.colors.text })
  expect(screen.getByText('Олени')).not.toHaveStyle({ fontSize: 15 })
  expect(screen.getByText('сьогодні')).toHaveStyle({ color: zatyshok.colors.link })
})

test('an outcome is said by a screen reader as it comes', async () => {
  await show(<LiveText tone="like">Невірний пароль</LiveText>)
  expect(screen.getByText('Невірний пароль').props.accessibilityLiveRegion).toBe('polite')
})
