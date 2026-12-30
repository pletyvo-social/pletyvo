import { phone } from './test/phone'

beforeEach(() => {
  phone.reset()
  jest.resetModules()
})

function start() {
  const { default: i18n, pickLanguage } = require('./i18n') as typeof import('./i18n')
  return { i18n, pickLanguage }
}

test("speaks the phone's first language that it knows", () => {
  phone.speaks('de', 'uk', 'en')
  const { i18n } = start()
  expect(i18n.t('app.retry')).toBe('Спробувати ще раз')
})

test('speaks English where it knows none', () => {
  phone.speaks('de')
  const { i18n } = start()
  expect(i18n.t('app.retry')).toBe('Try again')
})

test("keeps the person's pick through a restart", async () => {
  phone.speaks('uk')
  const { i18n, pickLanguage } = start()
  await pickLanguage('en')
  expect(i18n.t('app.retry')).toBe('Try again')

  jest.resetModules()
  const again = start()
  expect(again.i18n).not.toBe(i18n)
  expect(again.i18n.t('app.retry')).toBe('Try again')
})
