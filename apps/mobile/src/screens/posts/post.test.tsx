import { act, waitFor } from '@testing-library/react-native'
import { go, goBack, header, openApp, page, press, pull, signedInBefore, tabBar } from '../../test/app'
import { phone } from '../../test/phone'
import { commentOf, olena, pageOf, postOf } from '../../test/posts'
import { type Answers, later, none, refuse, serve } from '../../test/server'
import { PATIENTLY, readerTold } from '../../test/show'

/** The page of the post `p1`, over the feed. */
async function postPage(answers: Answers = {}) {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp()
  await go('/p/p1')
  return { server, app }
}

const mine = postOf({ author: olena, may: { delete: true } })
const askToDelete = async () => {
  await press('Post actions')
  await press('Delete post')
  await phone.answer('Delete')
}

test('shows the post under its own title, with its comments open', async () => {
  await postPage(pageOf(postOf(), commentOf()))
  expect(header().title).toBe('Post')
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
  await waitFor(() => expect(page().getByText('Well said')).toBeOnTheScreen())
})

test.each([
  ['gone or hidden', 404],
  ['no post at all', 400],
])('says so when the post is %s, with a way to the feed', async (_, status) => {
  const { app } = await postPage({ 'GET /posts/p1': refuse(status, 'POST_NOT_FOUND', 'Not found.') })
  await waitFor(() =>
    expect(page().getByText("This post doesn't exist, was deleted, or isn't shown to you.")).toBeOnTheScreen(),
  )
  expect(page().queryByText('Not found.')).toBeNull()
  await press('Back to the feed')
  expect(app.path()).toBe('/feed')
})

test('says what else went wrong, and asks again', async () => {
  const { server } = await postPage({ ...pageOf(postOf()), 'GET /posts/p1': refuse(500, 'BROKEN', 'Broken.') })
  await waitFor(() => expect(page().getByText('Broken.')).toBeOnTheScreen())
  server.answers['GET /posts/p1'] = postOf()
  await press('Try again')
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
})

test('pulled down, says when it could not be read again, and stays', async () => {
  const { server } = await postPage(pageOf(postOf()))
  server.answers['GET /posts/p1'] = refuse(500, 'BROKEN', 'Broken.')
  await pull()
  await waitFor(() => expect(page().getByTestId('notice')).toHaveTextContent('Broken.'))
  expect(page().getByText('Hello')).toBeOnTheScreen()
})

test.each([
  ['pulled down', pull],
  [
    'come back to',
    async () => {
      await tabBar()!.press('Friends')
      await tabBar()!.press('Feed')
    },
  ],
])('%s, says when the post is gone since', async (_, readAgain) => {
  const { server } = await postPage({ ...pageOf(postOf()), 'GET /friends': none })
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
  server.answers['GET /posts/p1'] = refuse(404, 'POST_NOT_FOUND', 'Not found.')
  await readAgain()
  await waitFor(() =>
    expect(page().getByText("This post doesn't exist, was deleted, or isn't shown to you.")).toBeOnTheScreen(),
  )
  expect(page().queryByText('Hello')).toBeNull()
})

test('another post is a page of its own', async () => {
  await postPage({ ...pageOf(postOf()), ...pageOf(postOf({ id: 'p2', content: '<p>Another</p>' })) })
  await go('/p/p2')
  await waitFor(() => expect(page().getByText('Another')).toBeOnTheScreen())
  await goBack()
  expect(page().getByText('Hello')).toBeOnTheScreen()
})

test('leaves for the feed once the post is deleted', async () => {
  const { app } = await postPage({ ...pageOf(mine), 'DELETE /posts/p1': null })
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
  await askToDelete()
  await waitFor(() => expect(app.path()).toBe('/feed'))
  await waitFor(() => expect(readerTold()).toEqual(['Post deleted.']), PATIENTLY)
})

test('leaves the person where they went while it was being deleted', async () => {
  const answer = later<null>()
  const { app } = await postPage({
    ...pageOf(mine),
    ...pageOf(postOf({ id: 'p2' })),
    'DELETE /posts/p1': answer.answer,
  })
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
  await askToDelete()
  await go('/p/p2')
  await act(async () => answer.come(null))
  expect(app.path()).toBe('/p/p2')
})

test('stays, and says why, when the post could not be deleted', async () => {
  const { app } = await postPage({ ...pageOf(mine), 'DELETE /posts/p1': refuse(500, 'BROKEN', 'Broken.') })
  await waitFor(() => expect(page().getByText('Hello')).toBeOnTheScreen())
  await askToDelete()
  await waitFor(() => expect(page().getByText('Broken.')).toBeOnTheScreen())
  expect(app.path()).toBe('/p/p1')
})
