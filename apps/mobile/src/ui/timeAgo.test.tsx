import { act, screen } from '@testing-library/react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Text } from './Text'
import { useTimeAgo } from './timeAgo'

const Ago = ({ at }: { at: string }) => <Text testID="ago">{useTimeAgo(at)}</Text>
const words = () => screen.getByTestId('ago').props.children as string
const pass = (minutes: number) => act(async () => jest.advanceTimersByTime(minutes * 60_000))

beforeEach(() => {
  phone.reset()
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

test('it stays right for as long as it is shown', async () => {
  await show(<Ago at={new Date().toISOString()} />)
  expect(words()).toBe('now')
  await pass(3)
  expect(words()).toMatch(/^3.minutes.ago$/)
  await pass(60 * 2)
  expect(words()).toMatch(/^2.hours.ago$/)
})

test('it is right at once when the app comes back to the front, and is left alone until then', async () => {
  await show(<Ago at={new Date().toISOString()} />)
  await phone.puts('background')
  await pass(60 * 5)
  expect(words()).toBe('now')
  await phone.puts('active')
  expect(words()).toMatch(/^5.hours.ago$/)
})

test('the end of a line doesn’t break it', async () => {
  await show(<Ago at={new Date(Date.now() - 7_200_000).toISOString()} />, 'uk')
  expect(words()).toBe('2\u00a0години\u00a0тому')
})
