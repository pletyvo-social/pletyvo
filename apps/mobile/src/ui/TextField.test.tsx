import { act, screen, userEvent, within } from '@testing-library/react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { TextField } from './TextField'

test('is found by its label, and says its hint and what is wrong', async () => {
  await show(<TextField label="Ім’я користувача" hint="Лише латиниця" error="Таке ім’я вже зайняте" />)
  const field = screen.getByLabelText('Ім’я користувача')
  expect(field.props.accessibilityHint).toBe('Таке ім’я вже зайняте. Лише латиниця')
  expect(screen.getByText('Таке ім’я вже зайняте').props.accessibilityLiveRegion).toBe('polite')
})

test('its label is not read twice', async () => {
  await show(<TextField label="Email" />)
  expect(screen.queryByText('Email')).toBeNull()
  expect(screen.getByText('Email', { includeHiddenElements: true })).toBeOnTheScreen()
})

test('takes what is typed', async () => {
  const typed = jest.fn()
  await show(<TextField label="Email" onChangeText={typed} />)
  await userEvent.type(screen.getByLabelText('Email'), 'ok')
  expect(typed).toHaveBeenLastCalledWith('ok')
})

test('a password is hidden until the person asks to see it', async () => {
  await show(<TextField label="Пароль" secret />, 'uk')
  const eye = screen.getByRole('switch', { name: 'Показати пароль' })
  expect(screen.getByLabelText('Пароль').props.secureTextEntry).toBe(true)
  expect(eye).not.toBeChecked()

  await userEvent.press(eye)
  expect(screen.getByLabelText('Пароль').props.secureTextEntry).toBe(false)
  expect(eye).toBeChecked()
})

test('the server beside a name goes under the field when the text is large', async () => {
  phone.window({ fontScale: 1 })
  await show(<TextField label="Ім’я користувача" suffix="@pletyvo.net.ua" />)
  const inField = () => within(screen.getByTestId('control')).queryByText('@pletyvo.net.ua', { includeHiddenElements: true })
  expect(inField()).not.toBeNull()

  await act(async () => phone.window({ fontScale: 2 }))
  expect(inField()).toBeNull()
  expect(screen.getByText('@pletyvo.net.ua', { includeHiddenElements: true })).toBeOnTheScreen()
})
