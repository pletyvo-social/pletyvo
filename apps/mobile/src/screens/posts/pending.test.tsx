import { act, waitFor } from '@testing-library/react-native'
import { openApp, page, press, signedInBefore } from '../../test/app'
import { pendingOf, postOf } from '../../test/posts'
import { type Answers, later, refuse, serve } from '../../test/server'

async function feedWith(answers: Answers = {}) {
  signedInBefore()
  const server = serve({ 'GET /pending-posts': { items: [pendingOf()] }, ...answers })
  await openApp()
  await waitFor(() => expect(page().getByText('Processing')).toBeOnTheScreen())
  return server
}

const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms))
const read = (server: { requests: () => string[] }, what: string) => server.requests().filter((each) => each.startsWith(what)).length

test('a post on its way shows to its author what is in it', async () => {
  await feedWith()
  for (const words of ['Olena', '2 photos, 1 video', 'Soon', 'Only you see this post until its photos and videos are ready.']) {
    expect(page().getByText(words)).toBeOnTheScreen()
  }
})

test('once it is published, the feed is read again', async () => {
  const server = await feedWith()
  const before = read(server, 'GET /feed')
  server.answers['GET /pending-posts'] = { items: [] }
  server.answers['GET /feed'] = { items: [postOf({ content: '<p>Soon</p>' })], nextCursor: null }
  await wait(1500)
  await waitFor(() => expect(page().queryByText('Processing')).toBeNull())
  expect(read(server, 'GET /feed')).toBe(before + 1)
  await waitFor(() => expect(page().getByText('Taras')).toBeOnTheScreen())
})

test('it stays in its place until the finished post is there, so that the page holds still', async () => {
  const server = await feedWith()
  const before = read(server, 'GET /feed')
  const answer = later<object>()
  server.answers['GET /pending-posts'] = { items: [] }
  server.answers['GET /feed'] = answer.answer
  await wait(1500)
  await waitFor(() => expect(read(server, 'GET /feed')).toBe(before + 1))
  expect(page().getByText('Processing')).toBeOnTheScreen()
  await act(async () => answer.come({ items: [postOf({ content: '<p>Soon</p>' })], nextCursor: null }))
  expect(page().queryByText('Processing')).toBeNull()
  expect(page().getByText('Taras')).toBeOnTheScreen()
})

test('one that is taken back goes at once', async () => {
  const server = await feedWith({ 'DELETE /pending-posts/w1': null })
  server.answers['GET /pending-posts'] = { items: [] }
  server.answers['GET /feed'] = later<object>().answer
  await press('Don’t publish')
  await waitFor(() => expect(page().queryByText('Processing')).toBeNull())
})

test('is taken back when its author wants that', async () => {
  const server = await feedWith({ 'DELETE /pending-posts/w1': null })
  server.answers['GET /pending-posts'] = { items: [] }
  await press('Don’t publish')
  await waitFor(() => expect(page().queryByText('Processing')).toBeNull())
  expect(server.requests()).toContain('DELETE /pending-posts/w1')
})

test('says why it could not be taken back', async () => {
  await feedWith({ 'DELETE /pending-posts/w1': refuse(500, 'BROKEN', 'Broken.') })
  await press('Don’t publish')
  await waitFor(() => expect(page().getByText('Broken.')).toBeOnTheScreen())
  expect(page().getByRole('button', { name: 'Don’t publish' })).toBeEnabled()
})

test('is just gone when it was published meanwhile', async () => {
  const server = await feedWith({ 'DELETE /pending-posts/w1': refuse(404, 'PENDING_POST_NOT_FOUND', 'Not found.') })
  server.answers['GET /pending-posts'] = { items: [] }
  await press('Don’t publish')
  await waitFor(() => expect(page().queryByText('Processing')).toBeNull())
  expect(page().queryByText('Not found.')).toBeNull()
})
