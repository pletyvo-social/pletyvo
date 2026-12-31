import { Alert, Platform } from 'react-native'
import i18n from '../i18n'
import { ask, tell, useQuestions } from './ask'
import { readerLooks } from './reader'

const question = { title: 'Видалити допис?', body: 'Його не можна буде повернути.', confirm: 'Видалити' }

let asked: Parameters<typeof Alert.alert>

afterEach(() => jest.restoreAllMocks())

beforeEach(async () => {
  await i18n.changeLanguage('uk')
  jest.spyOn(Alert, 'alert').mockImplementation((...parts) => void (asked = parts))
})

// The first: it goes by the time since a question was answered.
test('leaves a screen reader to look for its place in the page', async () => {
  const no = ask(question)
  expect(readerLooks()).toBe(false)
  asked[2]?.[0]?.onPress?.()
  expect(readerLooks()).toBe(true)
  await no
})

test('a no comes first, and what can’t be undone is marked', () => {
  void ask(question)
  const [title, body, buttons] = asked
  expect([title, body]).toEqual([question.title, question.body])
  expect(buttons?.map(({ text, style }) => [text, style])).toEqual([
    ['Скасувати', 'cancel'],
    ['Видалити', 'destructive'],
  ])
})

test('a plain go-ahead isn’t', () => {
  void ask({ ...question, confirm: 'Відкрити', plain: true, cancel: 'Лишитися' })
  expect(asked[2]?.map(({ text, style }) => [text, style])).toEqual([
    ['Лишитися', 'cancel'],
    ['Відкрити', 'default'],
  ])
})

test('what is only told has one button, to close it', () => {
  void tell('Перевірена людина')
  expect(asked[0]).toBe('Перевірена людина')
  expect(asked[2]?.map(({ text }) => text)).toEqual(['Закрити'])
})

test('answers with the button that was pressed', async () => {
  const yes = ask(question)
  asked[2]?.[1]?.onPress?.()
  expect(await yes).toBe(true)

  const no = ask(question)
  asked[2]?.[0]?.onPress?.()
  expect(await no).toBe(false)
})

test('Android shows them one after another, in a dialog of the app', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  const waiting = () => useQuestions.getState().waiting
  const first = ask(question)
  const second = ask({ ...question, plain: true })
  expect(Alert.alert).not.toHaveBeenCalled()
  expect(waiting().map(({ title, cancel, confirm, plain }) => [title, cancel, confirm, plain])).toEqual([
    ['Видалити допис?', 'Скасувати', 'Видалити', false],
    ['Видалити допис?', 'Скасувати', 'Видалити', true],
  ])

  waiting()[0].answer(true)
  expect(await first).toBe(true)
  expect(waiting()).toHaveLength(1)
  waiting()[0].answer(false)
  expect(await second).toBe(false)
  expect(waiting()).toEqual([])
})
