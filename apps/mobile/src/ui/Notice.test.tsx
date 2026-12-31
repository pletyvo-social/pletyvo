import { zatyshok } from '@pletyvo/core/themes'
import { screen } from '@testing-library/react-native'
import { show } from '../test/show'
import { Notice } from './Notice'

test('what went wrong stands out from the boxes around it, by more than its icon', async () => {
  await show(<Notice error>Неправильна пошта або пароль.</Notice>)
  expect(screen.getByTestId('notice')).toHaveStyle({ borderColor: zatyshok.colors.like })
})

test('what is done needs no such edge', async () => {
  await show(<Notice>Пароль змінено.</Notice>)
  expect(screen.getByTestId('notice')).not.toHaveStyle({ borderColor: zatyshok.colors.like })
})
