import { act, screen } from '@testing-library/react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Icon } from './Icon'

test('grows with the text, though less at the largest sizes', async () => {
  const size = () => screen.root?.props.width ?? screen.root?.props.bbWidth
  phone.window({ fontScale: 1 })
  await show(<Icon name="heart" size={20} />)
  expect(size()).toBe(20)
  await act(async () => phone.window({ fontScale: 1.3 }))
  expect(size()).toBe(26)
  await act(async () => phone.window({ fontScale: 3.1 }))
  expect(size()).toBe(35)
  await act(async () => phone.window({ fontScale: 0.8 }))
  expect(size()).toBe(20)
})

test('grows no more than its place allows', async () => {
  phone.window({ fontScale: 3.1 })
  await show(<Icon name="bell" size={20} most={1.25} />)
  expect(screen.root?.props.width ?? screen.root?.props.bbWidth).toBe(25)
})
