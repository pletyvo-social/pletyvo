import { clearSession, signedIn } from '@pletyvo/api-client/session'
import type { Friendship } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { useState } from 'react'
import '../../device/platform'
import { open } from '../../shell/open'
import { phone } from '../../test/phone'
import { type Answers, later, offline, refuse, serve, tokensFor } from '../../test/server'
import { readerAt, readerLed, show } from '../../test/show'
import { PersonButtons } from './PersonButtons'

jest.mock('../../shell/open', () => ({ ...jest.requireActual('../../shell/open'), open: jest.fn() }))

const REQUEST = '/friends/requests/%40taras%40example.org'

beforeEach(() => signedIn(tokensFor('olena')))
afterEach(async () => {
  await act(async () => clearSession())
  phone.reset()
  jest.mocked(open).mockClear()
})

function Page({ from, ...props }: { from: Friendship; banned?: boolean; remote?: boolean; writes?: boolean }) {
  const [friendship, setFriendship] = useState(from)
  return <PersonButtons handle="@taras@example.org" name="Taras" friendship={friendship} onChange={setFriendship} {...props} />
}
async function stand(from: Friendship, answers: Answers = {}, props: object = {}) {
  const server = serve(answers)
  await show(<Page from={from} {...props} />)
  return server
}
const names = () => screen.queryAllByRole('button').map(({ props }) => props.accessibilityLabel as string)
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }))

test('asks to be friends, and says that the request was sent', async () => {
  const answer = later<object>()
  const server = await stand('none', { 'POST /friends/requests': answer.answer })
  expect(names()).toEqual(['Add friend'])
  await press('Add friend')
  expect(screen.getByRole('button', { name: 'Add friend' })).toBeDisabled()
  await act(async () => answer.come({ friendship: 'requested' }))
  expect(server.sent('POST /friends/requests')).toEqual({ address: '@taras@example.org' })
  expect(names()).toEqual(['Request sent'])
  await readerAt('Request sent')
})

test('takes the request back', async () => {
  const server = await stand('requested', { [`DELETE ${REQUEST}?direction=outgoing`]: null })
  await press('Request sent')
  expect(screen.getByRole('header', { name: 'Your friend request' })).toBeOnTheScreen()
  await press('Cancel request')
  await waitFor(() => expect(names()).toEqual(['Add friend']))
  expect(server.requests()).toContain(`DELETE ${REQUEST}?direction=outgoing`)
  await readerAt('Add friend')
})

test('accepts their request, or declines it', async () => {
  await stand('incoming', { [`POST ${REQUEST}/accept`]: { friendship: 'friends' } })
  expect(names()).toEqual(['Accept', 'Decline'])
  await press('Accept')
  await waitFor(() => expect(names()).toEqual(['Friends']))
  await readerAt('Friends')
  await screen.unmount()

  await stand('incoming', { [`DELETE ${REQUEST}?direction=incoming`]: null })
  await press('Decline')
  await waitFor(() => expect(names()).toEqual(['Add friend']))
})

test('ends a friendship only once that is confirmed', async () => {
  const server = await stand('friends', { 'DELETE /friends/%40taras%40example.org': null })
  const remove = async () => {
    await press('Friends')
    await press('Remove from friends')
  }
  await remove()
  expect(phone.question()).toMatchObject({
    title: 'Remove Taras from friends?',
    body: "You'll no longer be friends. You can send a request again later.",
  })
  await phone.answer('Cancel')
  expect(names()).toEqual(['Friends'])
  expect(server.requests()).toEqual([])
  await remove()
  await phone.answer('Remove')
  await waitFor(() => expect(names()).toEqual(['Add friend']))
})

test('says why a step failed, and stays where it was', async () => {
  await stand('none', { 'POST /friends/requests': offline })
  await press('Add friend')
  await waitFor(() => expect(screen.getByText(/^Can't reach the server\./)).toBeOnTheScreen())
  expect(names()).toEqual(['Add friend'])
  expect(readerLed()).toEqual([])
})

test('offers a banned person nothing to start, only what ends a tie', async () => {
  serve()
  const banned = async (from: Friendship) => {
    await show(<Page from={from} banned />)
    const found = names()
    await screen.unmount()
    return found
  }
  expect(await banned('none')).toEqual([])
  expect(await banned('incoming')).toEqual(['Decline'])
  expect(await banned('requested')).toEqual(['Request sent'])
  expect(await banned('friends')).toEqual(['Friends'])
})

describe('writing to them', () => {
  test('opens the conversation', async () => {
    const server = await stand('friends', { 'POST /conversations': { id: 'c1' } }, { writes: true })
    expect(names()).toEqual(['Friends', 'Write'])
    await press('Write')
    await waitFor(() => expect(open).toHaveBeenCalledWith('/messages/c1'))
    expect(server.sent('POST /conversations')).toEqual({ handle: '@taras@example.org' })
  })

  test('says why it can’t be, in the words for someone of another server', async () => {
    await stand('none', { 'POST /conversations': refuse(409, 'E2EE_NOT_AVAILABLE') }, { writes: true, remote: true })
    await press('Write')
    const words = "This person hasn't turned messages on yet, or their server doesn't support them."
    await waitFor(() => expect(screen.getByText(words)).toBeOnTheScreen())
  })

  test('leads to the setting that hides the own profile from their server', async () => {
    await stand('none', { 'POST /conversations': refuse(403, 'MESSAGES_PROFILE_NOT_FEDERATED') }, { writes: true, remote: true })
    await press('Write')
    await waitFor(() => expect(screen.getByRole('link', { name: 'Change who sees your profile' })).toBeOnTheScreen())
    await fireEvent.press(screen.getByRole('link', { name: 'Change who sees your profile' }))
    expect(open).toHaveBeenCalledWith('/me/edit')
  })
})
