import { act, screen, within } from '@testing-library/react-native'
import { View } from 'react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Row } from './Row'

test('its mark goes below the words when the text is very large, and an arrow stays', async () => {
  phone.window({ fontScale: 1 })
  await show(<Row label="Сповіщення" mark={<View testID="mark" />} end={<View testID="arrow" />} onPress={jest.fn()} />)
  const belowWords = (id: string) => within(screen.getByTestId('words')).queryByTestId(id) !== null
  expect([belowWords('mark'), belowWords('arrow')]).toEqual([false, false])
  expect(screen.getByTestId('mark')).toBeOnTheScreen()

  await act(async () => phone.window({ fontScale: 3.1 }))
  expect([belowWords('mark'), belowWords('arrow')]).toEqual([true, false])
})
