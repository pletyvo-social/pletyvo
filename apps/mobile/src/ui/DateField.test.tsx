import type { Language } from '@pletyvo/i18n'
import { screen, userEvent } from '@testing-library/react-native'
import { useState } from 'react'
import { Platform } from 'react-native'
import { phone } from '../test/phone'
import { readerAt, show } from '../test/show'
import { DateField } from './DateField'

const { TZ } = process.env
beforeEach(() => phone.reset())
afterEach(() => {
  process.env.TZ = TZ
  jest.restoreAllMocks()
})

const changed = jest.fn()
function Birthday({ day, error }: { day: string; error?: string }) {
  const [value, setValue] = useState(day)
  const change = (to: string) => {
    changed(to)
    setValue(to)
  }
  return <DateField label="Birthday" value={value} onChange={change} min="1900-01-01" max="2026-12-31" start="1990-01-01" error={error} />
}
const birthday = (day: string, language?: Language) => show(<Birthday day={day} />, language)
const press = (name: string) => userEvent.press(screen.getByRole('button', { name }))

test('says the day in words, and what is wrong with it', async () => {
  await show(<Birthday day="1986-07-12" error="That day is yet to come." />)
  expect(screen.getByRole('button', { name: 'Birthday, July 12, 1986' })).toBeOnTheScreen()
  expect(screen.getByText('That day is yet to come.')).toBeOnTheScreen()
})

test('can be left without a day, and be made so again', async () => {
  await birthday('')
  expect(screen.getByRole('button', { name: 'Birthday, Not set' })).toBeOnTheScreen()
  expect(screen.queryByRole('button', { name: 'Clear: Birthday' })).toBeNull()
  await press('Birthday, Not set')
  // Nobody was born today: the wheel begins near more birthdays.
  expect(phone.date().value).toBe('1990-01-01')
  await press('Done')
  expect(changed).toHaveBeenLastCalledWith('1990-01-01')
  await press('Clear: Birthday')
  expect(changed).toHaveBeenLastCalledWith('')
  // The cross has gone, and a screen reader goes on from the day.
  await readerAt('Birthday, Not set')
})

test('an iPhone has a wheel in the app’s language, which counts once it is done', async () => {
  await birthday('1986-07-12', 'uk')
  changed.mockClear()
  await press('Birthday, 12 липня 1986 р.')
  expect(phone.date()).toMatchObject({ display: 'spinner', locale: 'uk', value: '1986-07-12', min: '1900-01-01', max: '2026-12-31' })
  await phone.date().pick('1987-02-01')
  expect(phone.date().value).toBe('1987-02-01')
  expect(changed).not.toHaveBeenCalled()
  await press('Готово')
  expect(changed).toHaveBeenLastCalledWith('1987-02-01')
  expect(phone.sheets()).toBe(0)

  // Closed without it, the wheel is where the day is the next time.
  await press('Birthday, 1 лютого 1987 р.')
  await phone.date().pick('2001-05-05')
  await press('Закрити')
  await press('Birthday, 1 лютого 1987 р.')
  expect(phone.date().value).toBe('1987-02-01')
})

test('Android has a dialog where one types it, with the app’s words on its buttons', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  await birthday('1986-07-12', 'uk')
  changed.mockClear()
  await press('Birthday, 12 липня 1986 р.')
  expect(phone.sheets()).toBe(0)
  expect(phone.date()).toMatchObject({ display: 'spinner', value: '1986-07-12', buttons: ['Готово', 'Скасувати'] })
  await phone.date().dismiss()
  expect(() => phone.date()).toThrow('No date picker')
  expect(changed).not.toHaveBeenCalled()

  await press('Birthday, 12 липня 1986 р.')
  await phone.date().pick('1987-02-01')
  expect(changed).toHaveBeenLastCalledWith('1987-02-01')
  expect(() => phone.date()).toThrow('No date picker')
})

test.each(['Pacific/Auckland', 'America/Los_Angeles'])('a day is the same day in %s', async (zone) => {
  process.env.TZ = zone
  await birthday('1986-07-12')
  await press('Birthday, July 12, 1986')
  expect(phone.date().value).toBe('1986-07-12')
  await phone.date().pick('1987-02-01')
  await press('Done')
  expect(changed).toHaveBeenLastCalledWith('1987-02-01')
  expect(screen.getByRole('button', { name: 'Birthday, February 1, 1987' })).toBeOnTheScreen()
})
