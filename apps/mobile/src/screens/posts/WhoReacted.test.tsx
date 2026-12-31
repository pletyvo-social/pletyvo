import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import '../../device/platform'
import { phone } from '../../test/phone'
import { choir, mavka, taras } from '../../test/posts'
import { later, offline, serve, tokensFor } from '../../test/server'
import { show } from '../../test/show'
import { WhoReacted } from './WhoReacted'

beforeEach(() => {
  phone.reset()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const first = 'GET /posts/c1/reactions?limit=50'
const names = () => screen.queryAllByTestId('reactor').map((each) => each.props.accessibilityLabel as string)

test('lists everyone, each with their emoji, a page at a time', async () => {
  const answer = later<object>()
  const server = serve({
    [first]: answer.answer,
    [`${first}&cursor=n1`]: { items: [{ actor: choir, emoji: '🔥' }], nextCursor: null },
  })
  await show(<WhoReacted commentId="c1" open onClose={() => undefined} />)
  expect(screen.getByRole('header', { name: 'Who reacted' })).toBeOnTheScreen()
  expect(screen.getByText('Loading…')).toBeOnTheScreen()
  await act(async () => answer.come({ items: [{ actor: taras, emoji: '👍' }, { actor: mavka, emoji: '😂' }], nextCursor: 'n1' }))
  expect(names()).toEqual(['Taras, 👍', 'Mavka, 😂'])
  await fireEvent.press(screen.getByRole('button', { name: 'Show more' }))
  await waitFor(() => expect(names()).toEqual(['Taras, 👍', 'Mavka, 😂', 'Choir, 🔥']))
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  expect(server.requests()).toHaveLength(2)
})

test('says when they could not be loaded, the first or the next ones, and asks again', async () => {
  const server = serve({ [first]: offline, [`${first}&cursor=n1`]: offline })
  await show(<WhoReacted commentId="c1" open onClose={() => undefined} />)
  expect(await screen.findByText("Couldn't load who reacted.")).toBeOnTheScreen()
  server.answers[first] = { items: [{ actor: taras, emoji: '👍' }], nextCursor: 'n1' }
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }))
  await fireEvent.press(await screen.findByRole('button', { name: 'Show more' }))
  expect(await screen.findByText("Couldn't load who reacted.")).toBeOnTheScreen()
  expect(names()).toEqual(['Taras, 👍'])
  server.answers[`${first}&cursor=n1`] = { items: [{ actor: choir, emoji: '🔥' }], nextCursor: null }
  await fireEvent.press(screen.getByRole('button', { name: 'Show more' }))
  await waitFor(() => expect(names()).toEqual(['Taras, 👍', 'Choir, 🔥']))
  expect(screen.queryByText("Couldn't load who reacted.")).toBeNull()
})

test('asks for nothing until it is open', async () => {
  const server = serve()
  await show(<WhoReacted commentId="c1" open={false} onClose={() => undefined} />)
  expect(server.requests()).toEqual([])
})
