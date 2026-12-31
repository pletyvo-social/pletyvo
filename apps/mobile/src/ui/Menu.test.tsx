import { act, screen, userEvent } from '@testing-library/react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Menu } from './Menu'

test('opens a list and does what is picked once the list is gone', async () => {
  const seen: string[] = []
  await show(
    <Menu
      label="Дії з дописом"
      items={[
        { id: 'edit', label: 'Редагувати', icon: 'pencil', onSelect: () => seen.push(`edit, sheets: ${phone.sheets()}`) },
        { id: 'line', separator: true },
        { id: 'delete', label: 'Видалити', icon: 'trash', onSelect: () => seen.push('delete') },
      ]}
    />,
  )
  expect(screen.queryByRole('button', { name: 'Видалити' })).toBeNull()
  await userEvent.press(screen.getByRole('button', { name: 'Дії з дописом' }))
  expect(screen.getByRole('button', { name: 'Видалити' })).toBeOnTheScreen()

  await userEvent.press(screen.getByRole('button', { name: 'Редагувати' }))
  expect(seen).toEqual(['edit, sheets: 0'])
  expect(screen.queryByRole('button', { name: 'Видалити' })).toBeNull()
})

test('does nothing when it is closed without a pick', async () => {
  const remove = jest.fn()
  await show(<Menu label="Дії" items={[{ id: 'delete', label: 'Видалити', icon: 'trash', onSelect: remove }]} />)
  await userEvent.press(screen.getByRole('button', { name: 'Дії' }))
  await act(async () => phone.back())
  expect(screen.queryByRole('button', { name: 'Видалити' })).toBeNull()
  expect(remove).not.toHaveBeenCalled()
})

test('its button can stand among small ones, or at an edge', async () => {
  phone.window({ fontScale: 1 })
  await show(
    <>
      <Menu label="Among" items={[]} small />
      <Menu label="At the edge" items={[]} edge="end" />
    </>,
  )
  expect(screen.getByRole('button', { name: 'Among' })).toHaveStyle({ minWidth: 0, minHeight: 32 })
  expect(screen.getByRole('button', { name: 'At the edge' })).toHaveStyle({ minWidth: 32, minHeight: 44, alignItems: 'flex-end' })
})
