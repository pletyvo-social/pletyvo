import { screen, userEvent } from '@testing-library/react-native'
import { Platform } from 'react-native'
import { show } from '../test/show'
import { CheckRow, Choice, Select, SwitchRow } from './Choice'

const audiences = [
  { value: 'friends', label: 'Друзі', hint: 'Лише ті, кого ви додали' },
  { value: 'all', label: 'Усі' },
] as const

afterEach(() => jest.restoreAllMocks())

test('one of a group is chosen', async () => {
  const change = jest.fn()
  await show(<Choice label="Хто бачить" value="all" options={audiences} onChange={change} />)
  expect(screen.getByLabelText('Хто бачить').props.accessibilityRole).toBe('radiogroup')
  expect(screen.getByRole('button', { name: 'Усі' })).toBeSelected()
  const friends = screen.getByRole('button', { name: 'Друзі. Лише ті, кого ви додали' })
  expect(friends).not.toBeSelected()

  await userEvent.press(friends)
  expect(change).toHaveBeenCalledWith('friends')
})

test('a box is ticked, a switch is turned', async () => {
  const tick = jest.fn()
  await show(
    <>
      <CheckRow label="Прийняти правила" checked={false} onChange={tick} />
      <SwitchRow label="Сповіщення" on onChange={jest.fn()} />
    </>,
  )
  const box = screen.getByRole('switch', { name: 'Прийняти правила' })
  expect(box).not.toBeChecked()
  await userEvent.press(box)
  expect(tick).toHaveBeenCalledWith(true)

  expect(screen.getByRole('switch', { name: 'Сповіщення' })).toBeChecked()
})

test('Android has names of its own for them, and turns a switch by its whole line', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  const turn = jest.fn()
  await show(
    <>
      <Choice label="Хто бачить" value="all" options={audiences} onChange={jest.fn()} />
      <CheckRow label="Прийняти правила" checked onChange={jest.fn()} />
      <SwitchRow label="Сповіщення" hint="На цьому телефоні" on={false} onChange={turn} />
    </>,
  )
  expect(screen.getByRole('radio', { name: 'Усі' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Прийняти правила' })).toBeChecked()
  const line = screen.getByRole('switch', { name: 'Сповіщення. На цьому телефоні' })
  expect(line).not.toBeChecked()
  await userEvent.press(line)
  expect(turn).toHaveBeenCalledWith(true)
})

test('a list opens under what is chosen, and closes with the pick', async () => {
  const change = jest.fn()
  await show(<Select label="Хто бачить" value="friends" options={audiences} onChange={change} />)
  expect(screen.queryByRole('button', { name: 'Усі' })).toBeNull()

  await userEvent.press(screen.getByRole('button', { name: 'Хто бачить, Друзі' }))
  expect(screen.getByRole('button', { name: /^Друзі/ })).toBeSelected()
  await userEvent.press(screen.getByRole('button', { name: 'Усі' }))
  expect(change).toHaveBeenCalledWith('all')
  expect(screen.queryByRole('button', { name: 'Усі' })).toBeNull()
})
