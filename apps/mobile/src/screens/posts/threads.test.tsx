import type { Comment, Post } from '@pletyvo/types'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { go, goBack, openApp, page, press, pull, signedInBefore } from '../../test/app'
import { phone } from '../../test/phone'
import { commentOf, olena, postOf } from '../../test/posts'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { cursorsPut, scrolledTo, scrollList } from '../../test/show'

/** Posts with these ids, newest first, each with one comment that says so. */
const posts = (...ids: string[]) => ids.map((id) => postOf({ id, content: `<p>${id}</p>`, comments: 1 }))
const listOf = (items: (Post | Comment)[]) => ({ items, nextCursor: null })
const under = (id: string, ...comments: Partial<Comment>[]): Answers => ({
  [`GET /posts/${id}/comments?limit=3`]: listOf(comments.map((comment) => commentOf({ postId: id, ...comment }))),
})

async function feed(items: Post[], answers: Answers = {}) {
  signedInBefore()
  const server = serve({ 'GET /feed': listOf(items), ...answers })
  await openApp()
  await cursorsPut()
  scrolledTo()
  return { ...server, comments: () => server.requests().filter((asked) => asked.includes('/comments')) }
}

/** Opens or closes the comments of the post that is there first. */
const toggle = (count = 1) => fireEvent.press(page().getAllByRole('button', { name: `Comments ${count}` })[0])
const comments = () => page().queryAllByTestId('comment').length

test('the comments of a post open under it, and close again', async () => {
  const server = await feed(posts('a'), under('a', { content: '<p>First</p>' }))
  expect(server.comments()).toEqual([])
  await toggle()
  await waitFor(() => expect(page().getByText('First')).toBeOnTheScreen())
  await toggle()
  expect(page().queryByText('First')).toBeNull()
  await toggle()
  expect(page().getByText('First')).toBeOnTheScreen()
  expect(server.comments()).toEqual(['GET /posts/a/comments?limit=3'])
})

test('come into view with the button that opened them, and leave the page alone after that', async () => {
  const answer = later<object>()
  await feed(posts('a'), { 'GET /posts/a/comments?limit=3': answer.answer })
  const grow = () => fireEvent(page().getByTestId('under'), 'layout', { nativeEvent: { layout: { height: 200 } } })
  await grow()
  expect(scrolledTo()).toEqual([])
  await toggle()
  await grow()
  expect(scrolledTo()).toHaveLength(1)
  await act(async () => answer.come(listOf([commentOf({ postId: 'a' })])))
  await grow()
  expect(scrolledTo()).toHaveLength(1)
  await grow()
  expect(scrolledTo()).toEqual([])
})

test('the keyboard comes at once only where there is nothing to read yet', async () => {
  const [read, silent] = posts('b', 'a')
  await feed([read, { ...silent, comments: 0 }], { ...under('a'), ...under('b', {}) })
  await toggle()
  await waitFor(() => expect(comments()).toBe(1))
  expect(await cursorsPut()).toEqual([])
  await toggle(0)
  expect(await cursorsPut()).toEqual(['Your comment'])
})

test('a post that is scrolled away and back has its comments and what was begun', async () => {
  const items = posts(...Array.from({ length: 30 }, (_, n) => `p${99 - n}`))
  const server = await feed(items, under('p99', { content: '<p>First</p>' }))
  await toggle()
  await waitFor(() => expect(page().getByText('First')).toBeOnTheScreen())
  await fireEvent.changeText(page().getByLabelText('Your comment'), 'Half')
  await scrollList(2500)
  expect(page().queryByText('First')).toBeNull()
  await scrollList(0)
  expect(page().getByText('First')).toBeOnTheScreen()
  expect(page().getByLabelText('Your comment').props.value).toBe('Half')
  expect(server.comments()).toHaveLength(1)
  expect(await cursorsPut()).toEqual([])
})

test('a pull reads the open ones again after the posts, and the closed ones once they are opened', async () => {
  const server = await feed(posts('b', 'a'), {
    ...under('a', { id: 'a1' }),
    ...under('b', { id: 'b1' }),
    'GET /posts/b/comments?limit=21': listOf([commentOf({ id: 'b2', content: '<p>New</p>' }), commentOf({ id: 'b1' })]),
  })
  await toggle()
  await waitFor(() => expect(comments()).toBe(1))
  const second = () => fireEvent.press(page().getAllByRole('button', { name: 'Comments 1' })[1])
  await second()
  await waitFor(() => expect(comments()).toBe(2))
  await second()
  const before = server.requests().length
  await pull()
  await waitFor(() => expect(page().getByText('New')).toBeOnTheScreen())
  expect(server.requests().slice(before).filter((asked) => /feed|comments/.test(asked))).toEqual([
    'GET /feed?limit=20',
    'GET /posts/b/comments?limit=21',
  ])
  await second()
  await waitFor(() => expect(server.comments().at(-1)).toBe('GET /posts/a/comments?limit=3'))
})

test('a pull that fails leaves what was read', async () => {
  const server = await feed(posts('a'), under('a', { content: '<p>First</p>' }))
  await toggle()
  await waitFor(() => expect(page().getByText('First')).toBeOnTheScreen())
  await toggle()
  server.answers['GET /feed'] = offline
  await pull()
  await waitFor(() => expect(page().getByText(/^Can't reach the server\./)).toBeOnTheScreen())
  await toggle()
  expect(page().getByText('First')).toBeOnTheScreen()
  expect(server.comments()).toHaveLength(1)
})

test('a pull says when the comments could not be read, but not when their post is hidden meanwhile', async () => {
  const server = await feed(posts('a'), under('a', { content: '<p>First</p>' }))
  await toggle()
  await waitFor(() => expect(page().getByText('First')).toBeOnTheScreen())
  const again = 'GET /posts/a/comments?limit=21'
  server.answers[again] = refuse(404, 'NOT_FOUND')
  await pull()
  await waitFor(() => expect(server.requests()).toContain(again))
  expect(page().queryByTestId('notice')).toBeNull()
  server.answers[again] = offline
  await pull()
  await waitFor(() => expect(page().getByTestId('notice')).toBeOnTheScreen())
  expect(page().getByText('First')).toBeOnTheScreen()
})

test('nothing more is asked about a post that has left the list', async () => {
  const server = await feed(posts('b', 'a'), under('b', {}))
  await toggle()
  await waitFor(() => expect(comments()).toBe(1))
  server.answers['GET /feed'] = listOf(posts('a'))
  server.answers['GET /posts/b/comments?limit=21'] = refuse(404, 'NOT_FOUND')
  await pull()
  await waitFor(() => expect(comments()).toBe(0))
  const asked = server.comments().length
  await pull()
  expect(server.comments()).toHaveLength(asked)
  expect(page().queryByTestId('notice')).toBeNull()
})

test('the count follows what one says, until the list has a newer word of it', async () => {
  const [post] = posts('a')
  const server = await feed([post], {
    ...under('a', {}),
    'POST /posts/a/comments': commentOf({ id: 'c2', postId: 'a', author: olena, content: '<p>Mine</p>', may: { delete: true } }),
    'DELETE /posts/c2': null,
  })
  await toggle()
  await waitFor(() => expect(comments()).toBe(1))
  await fireEvent(page().getByLabelText('Your comment'), 'focus')
  await fireEvent.changeText(page().getByLabelText('Your comment'), 'Mine')
  await press('Send comment')
  await waitFor(() => expect(page().getByRole('button', { name: 'Comments 2' })).toBeOnTheScreen())
  await press("Actions for Olena's comment")
  await press('Delete')
  await phone.answer('Delete')
  await waitFor(() => expect(page().getByRole('button', { name: 'Comments 1' })).toBeOnTheScreen())
  server.answers['GET /feed'] = listOf([{ ...post, comments: 7 }])
  server.answers['GET /posts/a/comments?limit=21'] = listOf([commentOf({ postId: 'a' })])
  await pull()
  await waitFor(() => expect(page().getByRole('button', { name: 'Comments 7' })).toBeOnTheScreen())
})

test('what one says under a post is there on its page too, and the other way round', async () => {
  const [post] = posts('a')
  await feed([post], { ...under('a', {}), 'GET /posts/a': post, 'GET /posts/a/comments?limit=21': listOf([commentOf({ postId: 'a' })]) })
  await toggle()
  await waitFor(() => expect(comments()).toBe(1))
  await fireEvent.changeText(page().getByLabelText('Your comment'), 'Half')
  await go('/p/a')
  await waitFor(() => expect(page().getByLabelText('Your comment').props.value).toBe('Half'))
  await fireEvent.changeText(page().getByLabelText('Your comment'), 'Half more')
  await goBack()
  expect(page().getByLabelText('Your comment').props.value).toBe('Half more')
})
