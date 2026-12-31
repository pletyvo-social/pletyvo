import { Platform } from 'react-native'
import i18n from '../i18n'
import { spoken } from './spoken'

afterEach(() => jest.restoreAllMocks())

test('says in the phone’s language whether more is shown: an iPhone has no words of its own for it', async () => {
  await i18n.changeLanguage('uk')
  expect(spoken('button', { expanded: true })).toEqual({
    accessibilityRole: 'button',
    accessibilityState: {},
    accessibilityValue: { text: 'розгорнуто' },
  })
  expect(spoken('button', { expanded: false, disabled: true })).toMatchObject({
    accessibilityState: { disabled: true },
    accessibilityValue: { text: 'згорнуто' },
  })
  expect(spoken('button', {})).not.toHaveProperty('accessibilityValue')
})

test('leaves it to Android, which says it by itself', () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  expect(spoken('button', { expanded: true })).toEqual({ accessibilityRole: 'button', accessibilityState: { expanded: true } })
})
