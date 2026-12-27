import { describe, expect, it } from 'vitest'
import i18n from '../../i18n'
import { retentionChoice, retentionNow, retentionSentence } from './retentionText'

const en = i18n.getFixedT('en')
const uk = i18n.getFixedT('uk')

describe('the line a change of retention shows', () => {
  it('says who set what, in English', () => {
    expect(retentionSentence(en, { value: '7d', mine: true, name: 'Olena' })).toBe('You set messages to be deleted after a week')
    expect(retentionSentence(en, { value: '30m', mine: false, name: 'Olena' })).toBe('Olena set messages to be deleted after 30 minutes')
    expect(retentionSentence(en, { value: '1d', mine: false, name: 'Olena' })).toBe('Olena set messages to be deleted after 1 day')
    expect(retentionSentence(en, { value: '0', mine: true, name: 'Olena' })).toBe('You turned off deleting messages')
    expect(retentionSentence(en, { value: '0', mine: false, name: 'Olena' })).toBe('Olena turned off deleting messages')
  })

  it('says it in Ukrainian, with no guess at anyone’s gender', () => {
    expect(retentionSentence(uk, { value: '365d', mine: true, name: 'Олена' })).toBe('Ви змінили строк: повідомлення видалятимуться через рік')
    expect(retentionSentence(uk, { value: '1d', mine: false, name: 'Олена' })).toBe('Строк змінено (Олена): повідомлення видалятимуться через 1 день')
    expect(retentionSentence(uk, { value: '2d', mine: false, name: 'Олена' })).toBe('Строк змінено (Олена): повідомлення видалятимуться через 2 дні')
    expect(retentionSentence(uk, { value: '5d', mine: false, name: 'Олена' })).toBe('Строк змінено (Олена): повідомлення видалятимуться через 5 днів')
    expect(retentionSentence(uk, { value: '21m', mine: true, name: 'Олена' })).toBe('Ви змінили строк: повідомлення видалятимуться через 21 хвилину')
    expect(retentionSentence(uk, { value: '0', mine: false, name: 'Олена' })).toBe('Видалення повідомлень вимкнено (Олена)')
    expect(retentionSentence(uk, { value: '0', mine: true, name: 'Олена' })).toBe('Ви вимкнули видалення повідомлень')
  })

  it('names each choice of the dialog', () => {
    expect(['0', '1d', '7d', '30d', '365d', '45m'].map((value) => retentionChoice(en, value))).toEqual([
      'Never',
      'After 1 day',
      'After a week',
      'After 30 days',
      'After a year',
      'After 45 minutes',
    ])
    expect(['0', '7d', '90d'].map((value) => retentionChoice(uk, value))).toEqual(['Ніколи', 'Через тиждень', 'Через 90 днів'])
  })

  it('says how long a chat keeps its messages now, and nothing where it keeps them', () => {
    expect(retentionNow(en, '90d')).toBe('New messages here are deleted for both of you after 90 days.')
    expect(retentionNow(en, '7d')).toBe('New messages here are deleted for both of you after a week.')
    expect(retentionNow(uk, '90d')).toBe('Нові повідомлення тут видаляються для вас обох через 90 днів.')
    expect(retentionNow(uk, '2d')).toBe('Нові повідомлення тут видаляються для вас обох через 2 дні.')
    expect(retentionNow(en, '0')).toBeNull()
    expect(retentionNow(en, 'nonsense')).toBeNull()
  })
})
