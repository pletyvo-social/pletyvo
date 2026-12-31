import type { Post } from '@pletyvo/types'
import { act, fireEvent, waitFor, within } from '@testing-library/react-native'
import { openApp, page, press, signedInBefore } from '../../test/app'
import { phone } from '../../test/phone'
import { clipOf, olena, pageOf, pictureOf, postOf, sharedOf } from '../../test/posts'
import { type Answers, later, refuse, serve } from '../../test/server'
import { cursorsPut, PATIENTLY, readerLed } from '../../test/show'

/** The feed with this post in it, and the sheet that shares it. */
async function sharing(post: Post, answers: Answers = {}) {
  signedInBefore()
  const server = serve({ 'GET /feed': { items: [post], nextCursor: null }, ...answers })
  const app = await openApp()
  await cursorsPut()
  await press('Share')
  await press('Share on my wall')
  return { server, app }
}

const SHARE = 'POST /posts/p1/shares'
const words = () => page().getByLabelText('Your words')
const done = () => waitFor(() => expect(page().getByText('Shared on your wall.')).toBeOnTheScreen())

test('shows the post to share, and leaves the keyboard closed: it may go without a word', async () => {
  await sharing(postOf({ media: [pictureOf('m1'), pictureOf('m2'), clipOf('m3')] }))
  expect(page().getByRole('header', { name: 'Share on your wall' })).toBeOnTheScreen()
  expect(page().getByText('Hello')).toBeOnTheScreen()
  expect(page().getByRole('image', { name: '2 photos, 1 video' })).toBeOnTheScreen()
  // Also to a screen reader, which would otherwise come to "Everyone" without a question.
  expect(page().getByText('Who will see the post')).toBeOnTheScreen()
  expect(page().getByRole('button', { name: 'Everyone' })).toBeSelected()
  expect(await cursorsPut()).toEqual([])
})

test('nothing in it leads away', async () => {
  const content = '<p>See <a href="https://example.org/">https://example.org/</a></p>'
  await sharing(postOf({ content, media: [pictureOf('m1', { altText: 'A cat' })] }))
  expect(page().getByText('See https://example.org/')).toBeOnTheScreen()
  expect(page().queryAllByRole('link')).toEqual([])
  const names = page().getAllByRole('button').map((each) => each.props.accessibilityLabel)
  expect(names).toEqual(['Close', 'Everyone', expect.stringMatching(/^Wall only/), expect.stringMatching(/^Friends/), 'Share'])
})

test('sends the words and who may read them, and then leads to it', async () => {
  const answer = later<Post>()
  const mine = postOf({ id: 'p9', author: olena, content: '<p>Look</p>', share: { post: sharedOf({ id: 'p1' }) } })
  const { server, app } = await sharing(postOf(), { [SHARE]: answer.answer, ...pageOf(mine) })
  await fireEvent.changeText(words(), ' Look ')
  await fireEvent.press(page().getByRole('button', { name: /^Friends/ }))
  await press('Share')
  expect(server.sent(SHARE)).toEqual({ content: 'Look', visibility: 'followers' })
  // It stays until the server has answered: closed, one wouldn't know whether it went.
  await act(async () => phone.back())
  expect(words().props.editable).toBe(false)
  expect(page().getByRole('button', { name: 'Close' })).toBeDisabled()
  await act(async () => answer.come(mine))
  await done()
  await press('View')
  expect(app.path()).toBe('/p/p9')
})

test('sends no words when there are none', async () => {
  const { server } = await sharing(postOf(), { [SHARE]: postOf({ id: 'p9' }) })
  await press('Share')
  await done()
  expect(server.sent(SHARE)).toEqual({ content: null, visibility: 'public' })
  await waitFor(() => expect(readerLed()).toEqual(['Shared on your wall.']), PATIENTLY)
})

test.each([
  ['the reason of the server', 'BUSY', 'Too many posts.', 'Too many posts.'],
  ['every reason it can have not to be shared', 'NOT_SHAREABLE', 'Gone.', "This post can't be shared: it isn't public, or it's no longer available."],
])('says %s when it does not go, and keeps the words', async (_, code, said, shown) => {
  const { server } = await sharing(postOf(), { [SHARE]: refuse(409, code, said) })
  await fireEvent.changeText(words(), 'Look')
  await press('Share')
  // Above the button, whatever one has scrolled to.
  await waitFor(() => expect(within(page().getByTestId('sheet foot')).getByText(shown)).toBeOnTheScreen())
  expect(words().props.value).toBe('Look')
  server.answers[SHARE] = postOf({ id: 'p9' })
  await press('Share')
  await done()
})

test('closed, forgets what was written', async () => {
  await sharing(postOf())
  await fireEvent.changeText(words(), 'Look')
  await fireEvent.press(page().getByRole('button', { name: /^Friends/ }))
  await press('Close')
  await press('Share')
  await press('Share on my wall')
  expect(words().props.value).toBe('')
  expect(page().getByRole('button', { name: 'Everyone' })).toBeSelected()
})

test('of a share, shares what that shares', async () => {
  await sharing(postOf({ content: '<p>Look</p>', share: { post: sharedOf({ content: '<p>The first one</p>' }) } }))
  expect(page().getByText('The first one')).toBeOnTheScreen()
  expect(page().queryByText('Look')).toBeNull()
})

test('is not offered for a post that is not for everyone', async () => {
  signedInBefore()
  serve({ 'GET /feed': { items: [postOf({ may: { share: false } })], nextCursor: null } })
  await openApp()
  await press('Share')
  expect(page().getByRole('button', { name: 'Copy link' })).toBeOnTheScreen()
  expect(page().queryByRole('button', { name: 'Share on my wall' })).toBeNull()
})
