import { act, screen, userEvent, within } from '@testing-library/react-native'
import { createRef } from 'react'
import { StyleSheet, type TextInputInstance } from 'react-native'
import { phone } from '../test/phone'
import { cursorsPut, show } from '../test/show'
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

test('is there for who wants to put the cursor into it', async () => {
  const held = createRef<TextInputInstance>()
  await show(<TextField ref={held} label="Email" />)
  await act(async () => held.current?.focus())
  expect(await cursorsPut()).toEqual(['Email'])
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

test('may grow higher where the text is larger', async () => {
  const highest = () => StyleSheet.flatten(screen.getByLabelText('Від себе').props.style).maxHeight
  phone.window({ fontScale: 1 })
  await show(<TextField label="Від себе" multiline most={150} value="" />)
  expect(highest()).toBe(150)
  await act(async () => phone.window({ fontScale: 1.5 }))
  expect(highest()).toBe(225)
})

test('begins as low as it is told, and higher where the text is larger', async () => {
  const lowest = () => StyleSheet.flatten(screen.getByLabelText('Опис').props.style).minHeight
  phone.window({ fontScale: 1 })
  await show(<TextField label="Опис" multiline least={60} value="" />)
  expect(lowest()).toBe(60)
  await act(async () => phone.window({ fontScale: 1.5 }))
  expect(lowest()).toBe(90)
})
