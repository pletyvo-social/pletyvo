import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { measureFirstChildLayout } from '@shopify/flash-list/dist/recyclerview/utils/measureLayout'
import { go, goBack, openApp, page, press, pull, signedInBefore, tabBar } from '../../test/app'
import { phone } from '../../test/phone'
import { choir, groupOf, marko, olena, pageOf, pendingOf, pictureOf, postOf } from '../../test/posts'
import { type Answers, later, none, offline, serve } from '../../test/server'
import { cursorsPut, heldBy, PATIENTLY, pullCircle, readerAt, readerLed, readerTold, scrolledTo, scrollList, sides } from '../../test/show'

async function feed(answers: Answers = {}) {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp()
  return { server, app }
}

const listOf = (...ids: string[]) => ({ items: ids.map((id) => postOf({ id, content: `<p>${id}</p>` })), nextCursor: null })
/** The words of the posts from top to bottom: the list places its rows itself, and uses them again. */
const words = () =>
  page()
    .getAllByTestId('paragraph')
    .map((each) => ({ words: each.children.join(''), top: topOf(each) }))
    .sort((a, b) => a.top - b.top)
    .map((each) => each.words)
const topOf = (part: ReturnType<ReturnType<typeof page>['getByTestId']> | null): number => {
  const { position, top } = StyleSheet.flatten(part?.props.style) ?? {}
  return !part || (position === 'absolute' && typeof top === 'number') ? Number(top) : topOf(part.parent)
}

describe('the posts', () => {
  test('show that they are loading, and then themselves', async () => {
    const answer = later<object>()
    await feed({ 'GET /feed': answer.answer })
    expect(page().getByText('Loading…')).toBeOnTheScreen()
    await act(async () => answer.come(listOf('one', 'two')))
    expect(words()).toEqual(['one', 'two'])
    expect(page().queryByText('Loading…')).toBeNull()
  })

  test('say when they could not be loaded, and are asked for again', async () => {
    const { server } = await feed({ 'GET /feed': offline })
    await waitFor(() => expect(page().getByText(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers['GET /feed'] = listOf('one')
    await press('Try again')
    await waitFor(() => expect(words()).toEqual(['one']))
  })

  test('say when there are none', async () => {
    await feed()
    expect(page().getByText('Nothing here yet.')).toBeOnTheScreen()
  })

  test('can be those of people or of groups alone', async () => {
    const items = [
      postOf({ id: 'a', content: '<p>of a person</p>' }),
      postOf({ id: 'b', content: '<p>in a group</p>', wall: choir }),
    ]
    await feed({ 'GET /feed': { items, nextCursor: null } })
    expect(page().getByText('Newest first. No algorithms, no ads.')).toBeOnTheScreen()
    await press('Groups')
    expect(words()).toEqual(['in a group'])
    await press('Friends')
    expect(words()).toEqual(['of a person'])
    await press('All')
    expect(words()).toEqual(['of a person', 'in a group'])
  })

  test('go on with older ones when asked, and ask again when that failed', async () => {
    const { server } = await feed({
      'GET /feed?limit=20': { ...listOf('new'), nextCursor: 'c1' },
      'GET /feed?limit=20&cursor=c1': offline,
    })
    expect(server.requests().filter((asked) => asked.includes('cursor'))).toEqual([])
    await press('Show older posts')
    await waitFor(() => expect(page().getByRole('button', { name: "Couldn't load older posts. Try again" })).toBeOnTheScreen())
    server.answers['GET /feed?limit=20&cursor=c1'] = listOf('old')
    await press("Couldn't load older posts. Try again")
    await waitFor(() => expect(words()).toEqual(['new', 'old']))
    expect(page().queryByRole('button', { name: 'Show older posts' })).toBeNull()
  })

  test('are gone on with by a screen reader at the first of the older ones', async () => {
    const items = [postOf({ id: 'p2', author: olena }), postOf({ id: 'p1' })]
    await feed({
      'GET /feed?limit=20': { ...listOf('p3'), nextCursor: 'c1' },
      'GET /feed?limit=20&cursor=c1': { items, nextCursor: null },
    })
    expect(readerLed()).toEqual([])
    await press('Show older posts')
    await waitFor(() => expect(readerLed()).toEqual(['Olena']), PATIENTLY)
  })

  test('are gone on with after a deleted one, or before it when it was the last', async () => {
    const items = [postOf({ id: 'p3', author: olena }), postOf({ id: 'p2', may: { delete: true } }), postOf({ id: 'p1', author: marko, may: { delete: true } })]
    await feed({ 'GET /feed': { items, nextCursor: null }, 'DELETE /posts/p2': null, 'DELETE /posts/p1': null })
    const remove = async (nth: number) => {
      await fireEvent.press(page().getAllByRole('button', { name: 'Post actions' })[nth])
      await press('Delete post')
      await phone.answer('Delete')
    }
    await remove(0)
    await readerAt('Marko')
    expect(readerTold()).toEqual(['Post deleted.'])
    await remove(0)
    await readerAt('Olena')
  })

  test('leave a screen reader on the page it has gone to by then, where it hears what has come of it', async () => {
    const answer = later<null>()
    const items = [postOf({ id: 'p2', author: olena, may: { delete: true } }), postOf({ id: 'p1' })]
    await feed({ 'GET /feed': { items, nextCursor: null }, 'DELETE /posts/p2': answer.answer, ...pageOf(items[1]) })
    await press('Post actions')
    await press('Delete post')
    await phone.answer('Delete')
    await go('/p/p1')
    await act(async () => answer.come(null))
    await waitFor(() => expect(readerTold()).toEqual(['Post deleted.']), PATIENTLY)
    await cursorsPut()
    expect(readerLed()).toEqual([])
  })
})

describe('a new post', () => {
  const field = () => page().getByLabelText('New post')
  const write = async (text: string) => {
    await fireEvent(field(), 'focus')
    await fireEvent.changeText(field(), text)
  }

  test('goes on the own wall, and is at the top of the feed at once', async () => {
    const { server } = await feed({
      'GET /feed': listOf('old'),
      'POST /walls/me/posts': postOf({ id: 'z', author: olena, content: '<p>mine</p>' }),
    })
    await write('mine')
    await press('Publish')
    await waitFor(() => expect(words()).toEqual(['mine', 'old']))
    expect(server.sent('POST /walls/me/posts')).toMatchObject({ content: 'mine', visibility: 'public' })
    expect(field().props.value).toBe('')
  })

  test('with a photo is shown as one that the server still processes', async () => {
    const { server } = await feed({
      'GET /feed': listOf('old'),
      'POST /walls/me/pending-posts': pendingOf({ text: 'with a photo', photos: 1 }),
      'GET /pending-posts': { items: [] },
    })
    phone.chooses({ name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 })
    await press('Photo/video')
    await press('Choose from the library')
    await write('with a photo')
    await waitFor(() => expect(page().getByRole('button', { name: 'Publish' })).toBeEnabled())
    server.answers['GET /pending-posts'] = { items: [pendingOf({ text: 'with a photo', photos: 1 })] }
    await press('Publish')
    await waitFor(() => expect(page().getByText('Processing')).toBeOnTheScreen())
    expect(server.sent('POST /walls/me/pending-posts')).toMatchObject({ content: 'with a photo', uploads: [{ altText: '' }] })
    expect(page().queryByRole('image', { name: 'Photo 1' })).toBeNull()
  })

  test('is still there after a look at another page', async () => {
    await feed({ 'GET /feed': listOf('old'), ...pageOf(postOf({ id: 'old' })) })
    await write('not yet')
    await go('/p/old')
    await goBack()
    expect(field().props.value).toBe('not yet')
  })
})

test('on a phone that lies on its side the posts are a column, clear of the camera and the corners', async () => {
  await feed({ 'GET /feed': listOf('one') })
  await act(async () => phone.window({ width: 402, height: 874 }))
  expect(sides()).toEqual([0, 0])
  await act(async () => phone.window({ width: 874, height: 402, left: 62, right: 62 }))
  expect(sides()).toEqual([117, 117])
})

test('a post that takes the row of another one starts anew', async () => {
  const items = ['a', 'b', 'c'].map((id) => postOf({ id, ...(id !== 'a' && { wall: choir }) }))
  await feed({ 'GET /feed': { items, nextCursor: null } })
  await press('Friends')
  await press('Share')
  await press('Copy link')
  await waitFor(() => expect(page().getByText('Link copied.')).toBeOnTheScreen())
  await press('Groups')
  expect(page().getAllByRole('button', { name: 'Share' })).toHaveLength(2)
  expect(page().queryByText('Link copied.')).toBeNull()
})

describe('pulled down', () => {
  test('asks for the first page once, and puts what is new on top', async () => {
    const { server } = await feed({
      'GET /feed?limit=20': { ...listOf('b'), nextCursor: 'c1' },
      'GET /feed?limit=20&cursor=c1': listOf('a'),
    })
    await press('Show older posts')
    await waitFor(() => expect(words()).toEqual(['b', 'a']))
    const before = server.requests().length
    const answer = later<object>()
    server.answers['GET /feed?limit=20'] = answer.answer
    await pull()
    expect(pullCircle().refreshing).toBe(true)
    await act(async () => answer.come({ ...listOf('c', 'b'), nextCursor: 'c1' }))
    expect(pullCircle().refreshing).toBe(false)
    expect(words()).toEqual(['c', 'b', 'a'])
    expect(server.requests().slice(before)).toEqual(['GET /feed?limit=20'])
  })

  test('keeps what it shows when nothing answers, and says so above it', async () => {
    const { server } = await feed({ 'GET /feed': listOf('one') })
    server.answers['GET /feed'] = offline
    await pull()
    await waitFor(() => expect(pullCircle().refreshing).toBe(false))
    expect(words()).toEqual(['one'])
    expect(page().getByTestId('notice')).toHaveTextContent(/^Can't reach the server\./)
    server.answers['GET /feed'] = listOf('two', 'one')
    await pull()
    expect(words()).toEqual(['two', 'one'])
    expect(page().queryByTestId('notice')).toBeNull()
  })

  test('shows how many like a post by now, also where one liked it here', async () => {
    const post = (count: number, liked: boolean) => ({ items: [postOf({ likes: { count, liked } })], nextCursor: null })
    const { server } = await feed({ 'GET /feed': post(2, false), 'PUT /posts/p1/like': { count: 3, liked: true } })
    await press('Like, 2 likes')
    await waitFor(() => expect(page().getByRole('button', { name: 'Like, 3 likes' })).toBeSelected())
    server.answers['GET /feed'] = post(7, true)
    await pull()
    await waitFor(() => expect(page().getByRole('button', { name: 'Like, 7 likes' })).toBeSelected())
  })

  test('asks anew for posts that could not be loaded', async () => {
    const { server } = await feed({ 'GET /feed': offline })
    await waitFor(() => expect(page().getByRole('button', { name: 'Try again' })).toBeOnTheScreen())
    await pull()
    await waitFor(() => expect(page().getByRole('button', { name: 'Try again' })).toBeOnTheScreen())
    // It is said once, in the place of the posts.
    expect(page().queryByTestId('notice')).toBeNull()
    server.answers['GET /feed'] = listOf('one')
    await pull()
    await waitFor(() => expect(words()).toEqual(['one']))
  })
})

describe('new posts', () => {
  // The list's own stand-ins for tests give what is above the rows no height.
  const measured = jest.mocked(measureFirstChildLayout)
  const flat = measured.getMockImplementation()
  afterEach(() => measured.mockImplementation(flat))
  const rowsFrom = async (y: number) => {
    measured.mockImplementation(() => ({ x: 0, y, width: 400, height: 900 }))
    await scrollList(1)
    await scrollList(0)
  }

  const first = Array.from({ length: 20 }, (_, n) => `m${20 - n}`.replace(/^m(.)$/, 'm0$1'))
  const older = { ...listOf(...first), nextCursor: 'm01' }

  test('show at once to someone who is back at the top', async () => {
    const { server } = await feed({ 'GET /feed': older })
    await scrollList(500)
    await scrollList(0)
    server.answers['GET /feed'] = { ...listOf('n1', ...first.slice(0, 19)), nextCursor: 'm02' }
    await pull()
    expect(words()[0]).toBe('n1')
    expect(heldBy()).toBe(0)
    // Nor does the page move once they scroll on.
    await scrollList(500)
    expect(heldBy()).toBe(0)
    expect(scrolledTo()).toEqual([])
  })

  test('leave someone who reads further down where they are', async () => {
    const { server } = await feed({ 'GET /feed': older })
    await scrollList(500)
    server.answers['GET /feed'] = { ...listOf('n2', 'n1', ...first.slice(0, 18)), nextCursor: 'm03' }
    await pull()
    // Two rows of 100 have come above.
    expect(heldBy()).toBe(200)
    expect(scrolledTo()).toEqual([])
  })

  test('show too while what is above the posts is still in view: one has just published there', async () => {
    const { server } = await feed({ 'GET /feed': older })
    await rowsFrom(200)
    await scrollList(50)
    server.answers['GET /feed'] = { ...listOf('n1', ...first.slice(0, 19)), nextCursor: 'm02' }
    await pull()
    expect(words()[0]).toBe('n1')
    expect(heldBy()).toBe(0)
    await scrollList(250)
    server.answers['GET /feed'] = { ...listOf('n2', 'n1', ...first.slice(0, 18)), nextCursor: 'm03' }
    await pull()
    expect(heldBy()).toBe(100)
  })

  // An iPhone takes the cursor from a field in a list that gets another part above it, as it did once one scrolled.
  test('find the list with the same parts at its top and further down', async () => {
    await feed({ 'GET /feed': older })
    expect(heldBy()).toBe(0)
    await scrollList(500)
    expect(heldBy()).toBe(0)
  })

  test('begin the page anew once more have come than are read at a time', async () => {
    const { server } = await feed({ 'GET /feed': older })
    await scrollList(500)
    server.answers['GET /feed'] = { ...listOf('n9', 'n8'), nextCursor: 'n8' }
    await pull()
    expect(words()).toEqual(['n9', 'n8'])
    expect(scrolledTo()).toEqual([0])
  })
})

describe('come back to', () => {
  const answers = { 'GET /feed': listOf('one'), 'GET /friends': none, ...pageOf(postOf({ id: 'one' })) }
  const reads = (server: { requests: () => string[] }) => server.requests().filter((asked) => asked.startsWith('GET /feed')).length

  test('is read again, as on the web, while what it shows stays', async () => {
    const { server } = await feed(answers)
    await tabBar()!.press('Friends')
    expect(reads(server)).toBe(1)
    const answer = later<object>()
    server.answers['GET /feed'] = answer.answer
    await tabBar()!.press('Feed')
    expect(reads(server)).toBe(2)
    expect(words()).toEqual(['one'])
    expect(pullCircle().refreshing).toBe(false)
    await act(async () => answer.come(listOf('two', 'one')))
    expect(words()).toEqual(['two', 'one'])
  })

  test('stays as it was, without a word, when nothing answers: nobody asked', async () => {
    const { server } = await feed(answers)
    await tabBar()!.press('Friends')
    server.answers['GET /feed'] = offline
    await tabBar()!.press('Feed')
    await waitFor(() => expect(reads(server)).toBe(2))
    expect(words()).toEqual(['one'])
    expect(page().queryByTestId('notice')).toBeNull()
  })

  test('from a photo it is as it was left', async () => {
    const { server } = await feed({ 'GET /feed': { items: [postOf({ media: [pictureOf('a')] })], nextCursor: null } })
    await press('Open photo 1 of 1')
    await goBack()
    expect(reads(server)).toBe(1)
  })

  test('has no post that was deleted on its own page', async () => {
    const mine = postOf({ id: 'one', author: olena, content: '<p>one</p>', may: { delete: true } })
    const old = { ...listOf('two'), items: [postOf({ id: 'two', content: '<p>two</p>' }), mine] }
    const { server, app } = await feed({ 'GET /feed': old, ...pageOf(mine), 'DELETE /posts/one': null })
    await go('/p/one')
    await press('Post actions')
    await press('Delete post')
    server.answers['GET /feed'] = offline
    await phone.answer('Delete')
    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(words()).toEqual(['two'])
  })
})

describe('under the posts', () => {
  const five = ['Aa', 'Bb', 'Cc', 'Dd', 'Ee', 'Ff'].map((name) => groupOf(name.toLowerCase(), name))

  test('are five of the own groups, and a way to all of them', async () => {
    const { app } = await feed({ 'GET /groups/mine': { items: five, nextCursor: null } })
    expect(page().getByText('My groups')).toBeOnTheScreen()
    expect(page().getByRole('link', { name: 'Ee' })).toBeOnTheScreen()
    expect(page().queryByRole('link', { name: 'Ff' })).toBeNull()
    await press('Aa')
    expect(app.path()).toBe('/g/aa')
  })

  test('leads to the groups of whoever has none', async () => {
    const { app } = await feed({ 'GET /groups/mine': none })
    await press("You're not in any group yet.")
    expect(app.tab()).toBe('(groups)')
  })

  test('is what server one is on, and who sees one from others', async () => {
    await feed({ 'GET /profiles/me/federation': { remoteServerCount: 3 } })
    expect(page().getByText("You're on pletyvo.net.ua. Friends from 3 other servers see you just as you see them.")).toBeOnTheScreen()
    expect(page().queryByRole('link', { name: 'Server rules' })).toBeNull()
  })

  test('waits for the posts and for all that it lists', async () => {
    const answer = later<object>()
    await feed({ 'GET /profiles/me/federation': answer.answer })
    expect(page().queryByText('My groups')).toBeNull()
    await act(async () => answer.come({ remoteServerCount: 0 }))
    expect(page().getByText('My groups')).toBeOnTheScreen()
  })

  test('shows no groups when they could not be loaded', async () => {
    await feed({ 'GET /groups/mine': offline })
    await waitFor(() => expect(page().getByText('My groups')).toBeOnTheScreen())
    expect(page().queryByText("You're not in any group yet.")).toBeNull()
  })
})

test('a link in a post to a page of the own server opens in the app', async () => {
  const address = 'https://pletyvo.net.ua/groups/choir'
  const { app } = await feed({
    'GET /feed': { items: [postOf({ content: `<p><a href="${address}">${address}</a></p>` })], nextCursor: null },
  })
  await fireEvent.press(page().getByRole('link', { name: address }))
  expect(app.path()).toBe('/g/choir')
})

test('a post that was liked is so when it comes back into view', async () => {
  const items = [postOf(), postOf({ id: 'p2', wall: choir, likes: { count: 5, liked: false } })]
  await feed({ 'GET /feed': { items, nextCursor: null }, 'PUT /posts/p1/like': { count: 3, liked: true } })
  await press('Like, 2 likes')
  await press('Groups')
  expect(page().queryByRole('button', { name: /^Like, 3/ })).toBeNull()
  await press('All')
  expect(page().getByRole('button', { name: 'Like, 3 likes' })).toBeSelected()
  expect(page().getByRole('button', { name: 'Like, 5 likes' })).not.toBeSelected()
})

test('what the viewer does with a post stays with it, not with its place in the list', async () => {
  const mine = (id: string) => postOf({ id, author: olena, content: `<p>${id}</p>`, may: { delete: true } })
  const { server } = await feed({ 'GET /feed': { items: [mine('b'), mine('a')], nextCursor: null }, 'PUT /posts/b/like': offline })
  await fireEvent.press(page().getAllByRole('button', { name: 'Like, 2 likes' })[0])
  await waitFor(() => expect(page().getByText("Couldn't save your like. Try again.")).toBeOnTheScreen())
  server.answers['GET /feed'] = { items: [mine('c'), mine('b'), mine('a')], nextCursor: null }
  await pull()
  await waitFor(() => expect(words()).toEqual(['c', 'b', 'a']))
  expect(page().getAllByText("Couldn't save your like. Try again.")).toHaveLength(1)
})
