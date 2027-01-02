import type { Post, ProfileView } from '@pletyvo/types'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import type { Language } from '@pletyvo/i18n'
import { albumIn, albumOf, albumsOf } from '../../test/albums'
import { go, goBack, header, openApp, page, press, pull, signedInBefore } from '../../test/app'
import { packsOf } from '../../test/packs'
import { phone } from '../../test/phone'
import { olena, pageOf, pendingOf, pictureOf, postOf, taras } from '../../test/posts'
import { type Answers, later, none, offline, profileOf, refuse, serve } from '../../test/server'
import { hold } from '../../test/show'

const HOST = 'pletyvo.net.ua'

/** Taras's page, as Olena sees it. */
const tarasIs = (more: Partial<ProfileView> = {}) =>
  profileOf('taras', HOST, { isOwner: false, friendship: 'none', counts: { posts: 1, groups: 2, friends: 3, photos: 0 }, ...more })

const listOf = (...items: Post[]) => ({ items, nextCursor: null })

type Open = { language?: Language; answers?: Answers }

async function openPage(path: string, { language, answers = {} }: Open) {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp({ language })
  server.asked.length = 0
  await go(path)
  return { server, app }
}
/** Taras's page, with these answers in place of the usual ones. */
const openTaras = (view: Partial<ProfileView> = {}, { answers, ...rest }: Open = {}) =>
  openPage('/u/taras', { ...rest, answers: { 'GET /profiles/taras': tarasIs(view), 'GET /walls/taras/posts': none, ...answers } })
/** Olena's own. */
const openOwn = (view: Partial<ProfileView> = {}, { answers, ...rest }: Open = {}) =>
  openPage('/me', { ...rest, answers: { 'GET /profiles/me': profileOf('olena', HOST, view), 'GET /walls/me/posts': none, ...answers } })

const link = (name: string | RegExp) => page().queryByRole('link', { name })
const text = (words: string | RegExp) => page().queryByText(words)

describe('a page that isn’t there yet, or can’t be shown', () => {
  test('says that it is loading, and then whose it is', async () => {
    const answer = later<ProfileView>()
    await openTaras({}, { answers: { 'GET /profiles/taras': answer.answer } })
    expect(text('Loading…')).toBeOnTheScreen()
    await act(async () => answer.come(tarasIs({ summary: 'Weaves baskets.' })))
    expect(page().getByRole('header', { name: 'Taras' })).toBeOnTheScreen()
    expect(text('@taras@pletyvo.net.ua')).toBeOnTheScreen()
    expect(text('Weaves baskets.')).toBeOnTheScreen()
  })

  test('says why it couldn’t be loaded, and asks again', async () => {
    const { server } = await openTaras({}, { answers: { 'GET /profiles/taras': offline } })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers['GET /profiles/taras'] = tarasIs()
    await press('Try again')
    await waitFor(() => expect(page().getByRole('header', { name: 'Taras' })).toBeOnTheScreen())
  })

  test('says that there is no such person', async () => {
    const gone = refuse(404, 'PROFILE_NOT_FOUND')
    await openTaras({}, { answers: { 'GET /profiles/taras': gone, 'GET /walls/taras/posts': gone } })
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
  })

  test('says so also when the person has gone since', async () => {
    const { server } = await openTaras()
    server.answers['GET /profiles/taras'] = refuse(404, 'PROFILE_NOT_FOUND')
    await pull()
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
    expect(text('Taras')).toBeNull()
  })
})

describe('a banned person', () => {
  const closed = { 'GET /walls/taras/posts': refuse(404, 'PROFILE_NOT_FOUND') }

  test('has a notice, their address and the banned picture, and no name', async () => {
    const { server } = await openTaras({ banned: true }, { answers: closed })
    expect(text('This account is banned on this server.')).toBeOnTheScreen()
    expect(page().getByRole('header', { name: 'Banned User' })).toBeOnTheScreen()
    expect(text('Taras')).toBeNull()
    expect(text('@taras@pletyvo.net.ua')).toBeOnTheScreen()
    expect(page().getByTestId('banned', { includeHiddenElements: true })).toBeTruthy()
    // No wall, photos or friends.
    expect(page().queryAllByRole('button')).toEqual([])
    expect(server.requests().filter((asked) => asked.includes('/albums'))).toEqual([])
  })

  test('is called blocked in Ukrainian', async () => {
    await openTaras({ banned: true }, { answers: closed, language: 'uk' })
    expect(text('Цей обліковий запис заблоковано на цьому сервері.')).toBeOnTheScreen()
  })
})

describe('a profile for friends only', () => {
  const closed = { friendsOnly: true, counts: { posts: 0, groups: 0, friends: 0, photos: 0 } }
  const wall = { 'GET /walls/taras/posts': refuse(404, 'PROFILE_NOT_FOUND') }

  test('shows whose it is, and a way to write and to ask to be friends', async () => {
    const { server } = await openTaras(closed, { answers: wall })
    expect(page().getByRole('header', { name: 'Taras' })).toBeOnTheScreen()
    expect(text('Only friends can see this profile.')).toBeOnTheScreen()
    expect(page().getByRole('button', { name: 'Write' })).toBeOnTheScreen()
    expect(page().getByRole('button', { name: 'Add friend' })).toBeOnTheScreen()
    expect(text('Wall')).toBeNull()
    expect(server.requests().filter((asked) => asked.includes('/albums'))).toEqual([])
  })

  test('opens once they are friends', async () => {
    const accept = 'POST /friends/requests/%40taras%40pletyvo.net.ua/accept'
    const { server } = await openTaras({ ...closed, friendship: 'incoming' }, { answers: { ...wall, [accept]: { friendship: 'friends' } } })
    server.answers['GET /profiles/taras'] = tarasIs({ friendship: 'friends', summary: 'My bio' })
    server.answers['GET /walls/taras/posts'] = listOf(postOf())
    await press('Accept')
    await waitFor(() => expect(text('My bio')).toBeOnTheScreen())
    expect(text('Hello')).toBeOnTheScreen()
  })

  test('opens when it is read again after they have accepted', async () => {
    const { server } = await openTaras({ ...closed, friendship: 'requested' }, { answers: wall })
    server.answers['GET /profiles/taras'] = tarasIs({ friendship: 'friends' })
    server.answers['GET /walls/taras/posts'] = listOf(postOf())
    await pull()
    await waitFor(() => expect(text('Hello')).toBeOnTheScreen())
  })
})

describe('a person of another server', () => {
  const path = '/profiles/%40taras%40b.example'
  const remote = (more: Partial<ProfileView> = {}) =>
    profileOf('@taras@b.example', 'b.example', {
      ...{ handle: '@taras@b.example', url: 'https://b.example/users/taras', displayName: 'Taras', summary: 'Weaves baskets.' },
      ...{ isOwner: false, friendship: 'friends', permissions: { post: false } },
      counts: { posts: 3, groups: 1, friends: 5, photos: 2, stickerPacks: 2 },
      ...more,
    })
  const openRemote = (view: Partial<ProfileView> = {}, language?: Language) =>
    openPage('/u/@taras@b.example', {
      language,
      answers: { [`GET ${path}`]: remote(view), [`GET ${path}/albums`]: albumsOf(), 'GET /walls/%40taras%40b.example/posts': none },
    })

  test('has no editing and no stickers; their friends are no link, and photos open by their address', async () => {
    const { app } = await openRemote()
    expect(page().getByRole('header', { name: 'Taras' })).toBeOnTheScreen()
    expect(link('Edit')).toBeNull()
    expect(link('Customize')).toBeNull()
    expect(text(/sticker/)).toBeNull()
    expect(text('5 friends')).toBeOnTheScreen()
    expect(link('5 friends')).toBeNull()
    // Their wall isn't written on from here: no form, and no claim that they closed it.
    expect(page().queryByTestId('composer')).toBeNull()
    expect(text(/take posts from others/)).toBeNull()
    await press('2 photos')
    expect(app.path()).toBe('/u/@taras@b.example/photos')
  })

  test('is called by the name in their address when they have no other', async () => {
    await openRemote({ displayName: null })
    expect(page().getByRole('header', { name: 'taras' })).toBeOnTheScreen()
  })

  test('has no counts while their server doesn’t answer, and it is said why', async () => {
    await openRemote({ unreachable: true, counts: { posts: 0, groups: 0, friends: 0, photos: 0 } })
    expect(text("b.example isn't answering; showing what this server knows.")).toBeOnTheScreen()
    expect(text('Weaves baskets.')).toBeOnTheScreen()
    expect(text(/^0 /)).toBeNull()
    expect(page().getByRole('header', { name: 'Wall' })).toBeOnTheScreen()
  })

  test.each([
    ['en', 'Their full page is on b.example.', 'Open it on b.example'],
    ['uk', 'Повна сторінка цієї людини — на b.example.', 'Відкрити на b.example'],
  ] as const)('is shown on their own server when that doesn’t answer for its people (%s)', async (language, words, name) => {
    const { server } = await openRemote({ elsewhere: true }, language)
    expect(text('Weaves baskets.')).toBeOnTheScreen()
    expect(text(words)).toBeOnTheScreen()
    // No wall, counts, buttons or photos.
    expect(page().queryAllByRole('button')).toEqual([])
    expect(server.requests().filter((asked) => asked.includes('/albums'))).toEqual([])
    await press(name)
    expect(phone.opened()).toEqual(['https://b.example/users/taras'])
  })
})

describe('what a page says of its person', () => {
  test('counts, the city, the birthday and links', async () => {
    const links = [{ label: 'My garden', url: 'https://garden.example/' }]
    await openTaras({ location: 'Lutsk', birthDate: '1990-05-01', links, counts: { posts: 1, groups: 2, friends: 3, photos: 0, stickerPacks: 1 } })
    for (const words of ['3 friends', '2 groups', '1 sticker pack', '0 photos', 'City: Lutsk', 'Birthday: May 1']) {
      expect(text(words)).toBeOnTheScreen()
    }
    expect(text(/^Profile visible to/)).toBeNull()
    await press('My garden')
    expect(phone.opened()).toEqual(['https://garden.example/'])
  })

  test('where a link leads, when it is held', async () => {
    await openTaras({ links: [{ label: 'My garden', url: 'https://garden.example/beds' }] })
    await hold(page().getByRole('link', { name: 'My garden' }))
    expect(text('https://garden.example/beds')).toBeOnTheScreen()
    expect(phone.opened()).toEqual([])
  })

  test('asks before it follows a link whose words name another place', async () => {
    await openTaras({ links: [{ label: 'bank.example', url: 'https://garden.example/' }] })
    await press('bank.example')
    expect(phone.opened()).toEqual([])
    await press('Open')
    await phone.sheets()
    expect(phone.opened()).toEqual(['https://garden.example/'])
  })

  test('says nothing of stickers that they don’t have', async () => {
    await openTaras({ counts: { posts: 1, groups: 2, friends: 3, photos: 0, stickerPacks: 0 } })
    expect(text('2 groups')).toBeOnTheScreen()
    expect(text(/sticker/)).toBeNull()
  })

  test('leads to their stickers and photos', async () => {
    const counts = { posts: 1, groups: 2, friends: 3, photos: 4, stickerPacks: 1 }
    const answers = { 'GET /profiles/taras/albums': albumsOf(), 'GET /profiles/taras/sticker-packs': packsOf([]) }
    const { app } = await openTaras({ counts }, { answers })
    await press('1 sticker pack')
    expect(app.path()).toBe('/u/taras/stickers')
    await goBack()
    await press('4 photos')
    expect(app.path()).toBe('/u/taras/photos')
  })

  test('shows music and a quote, above the wall or below it', async () => {
    const appearance = { ...tarasIs().appearance, layout: { sections: ['quote' as const, 'wall' as const, 'music' as const] } }
    await openTaras({ music: 'DakhaBrakha', quote: 'Slowly.', appearance })
    const words = page()
      .getAllByText(/^(Slowly\.|Wall|DakhaBrakha)/)
      .map(({ children }) => children[0])
    expect(words).toEqual(['Slowly.', 'Wall', 'DakhaBrakha'])
    expect(page().getByRole('header', { name: 'Music' })).toBeOnTheScreen()
  })

  test('opens the cover and the picture on the whole screen', async () => {
    const appearance = { ...tarasIs().appearance, cover: pictureOf('cover'), avatar: pictureOf('avatar') }
    const { app } = await openTaras({ appearance })
    await press('Open cover')
    expect(app.path()).toBe('/photo')
    await goBack()
    await press('Open photo: Taras')
    expect(app.path()).toBe('/photo')
  })

  test('follows where the two stand', async () => {
    const ask = 'POST /friends/requests'
    await openTaras({}, { answers: { [ask]: { friendship: 'friends' } } })
    expect(text('3 friends')).toBeOnTheScreen()
    await press('Add friend')
    await waitFor(() => expect(text('4 friends')).toBeOnTheScreen())
    expect(page().getByRole('button', { name: 'Friends' })).toBeOnTheScreen()
  })
})

describe('the photos', () => {
  const counts = { posts: 1, groups: 0, friends: 0, photos: 12 }
  const albums = albumsOf({
    items: [albumIn('a1', 'Garden', 7), albumIn('a2', 'Empty', 0), albumIn('a3', 'River', 1)],
    fromPosts: { photoCount: 4, previews: [pictureOf('p')] },
  })

  test('are the first albums with something in them, and those of posts', async () => {
    const { app } = await openTaras({ counts }, { answers: { 'GET /profiles/taras/albums': albums, 'GET /profiles/taras/photos': none, 'GET /albums/a1': albumOf() } })
    await waitFor(() => expect(link('Garden, 7 photos')).toBeOnTheScreen())
    // Each by its cover alone: they are small here.
    expect(link('Garden, 7 photos')!.queryAll(({ props }) => props.testID === 'picture')).toHaveLength(1)
    expect(link(/^Empty/)).toBeNull()
    expect(link('River, 1 photo')).toBeOnTheScreen()
    await press('Garden, 7 photos')
    expect(app.path()).toBe('/albums/a1')
    await goBack()
    await press('From posts, 4 photos')
    expect(app.path()).toBe('/u/taras/photos/posts')
    await goBack()
    await press('All 12 photos')
    expect(app.path()).toBe('/u/taras/photos')
  })

  test.each([
    [1, '33.33%'],
    [2, '50%'],
    [3.1, '100%'],
  ])('have more room for their names where the text is %s times as large', async (fontScale, width) => {
    phone.window({ fontScale })
    await openTaras({ counts }, { answers: { 'GET /profiles/taras/albums': albums } })
    await waitFor(() => expect(link('River, 1 photo')).toBeOnTheScreen())
    expect(link('River, 1 photo')!.parent).toHaveStyle({ width })
  })

  test('are not asked for when there are none', async () => {
    const { server } = await openTaras()
    expect(server.requests().filter((asked) => asked.includes('/albums'))).toEqual([])
    expect(page().queryByRole('header', { name: 'Photos' })).toBeNull()
  })

  test('say when they couldn’t be read, and are asked for again', async () => {
    const { server } = await openTaras({ counts }, { answers: { 'GET /profiles/taras/albums': offline } })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers['GET /profiles/taras/albums'] = albums
    await press('Try again')
    await waitFor(() => expect(link('Garden, 7 photos')).toBeOnTheScreen())
  })
})

describe('the wall', () => {
  test('takes a post from someone else, and says who may delete it', async () => {
    const post = postOf({ id: 'p9', author: olena, wall: taras, content: '<p>For you</p>' })
    const { server } = await openTaras({}, { answers: { 'POST /walls/taras/posts': post } })
    expect(page().getByRole('header', { name: 'Wall · 1 post' })).toBeOnTheScreen()
    const field = page().getByLabelText('Write on the wall')
    expect(field.props.placeholder).toBe('Leave a post on this wall…')
    await fireEvent(field, 'focus')
    expect(text('The post will appear on this wall. You or the wall’s owner can delete it.')).toBeOnTheScreen()
    await fireEvent.changeText(field, 'For you')
    await press('Publish')
    await waitFor(() => expect(text('For you')).toBeOnTheScreen())
    expect(server.sent('POST /walls/taras/posts')).toMatchObject({ content: 'For you' })
    expect(page().getByRole('header', { name: 'Wall · 2 posts' })).toBeOnTheScreen()
  })

  test('says that it is closed to others', async () => {
    await openTaras({ permissions: { post: false } })
    expect(text('The owner of this wall doesn’t take posts from others.')).toBeOnTheScreen()
    expect(page().queryByTestId('composer')).toBeNull()
  })

  test('says that there are no posts', async () => {
    await openTaras()
    expect(text('No posts here yet.')).toBeOnTheScreen()
  })

  test('counts a deleted post out, also one that was deleted on its own page', async () => {
    const mine = { author: olena, wall: taras, may: { delete: true } }
    const posts = [postOf({ id: 'p2', ...mine, content: '<p>two</p>' }), postOf({ id: 'p1', ...mine, content: '<p>one</p>' })]
    const elsewhere = postOf({ id: 'p3', author: olena, may: { delete: true } })
    const { server, app } = await openTaras(
      { counts: { posts: 5, groups: 0, friends: 0, photos: 0 } },
      {
        answers: {
          ...pageOf(posts[1]),
          ...pageOf(elsewhere),
          ...{ 'GET /walls/taras/posts': listOf(...posts), 'DELETE /posts/p2': null, 'DELETE /posts/p1': null, 'DELETE /posts/p3': null },
        },
      },
    )
    const remove = async () => {
      await fireEvent.press(page().getAllByRole('button', { name: 'Post actions' })[0])
      await press('Delete post')
      await phone.answer('Delete')
    }
    const counted = (posts: number) => waitFor(() => expect(page().getByRole('header', { name: `Wall · ${posts} posts` })).toBeOnTheScreen())
    await remove()
    await counted(4)
    // Nothing answers when one comes back: what shows is what the page itself has counted.
    Object.assign(server.answers, { 'GET /profiles/taras': offline, 'GET /walls/taras/posts': offline })
    await go('/p/p1')
    await remove()
    await waitFor(() => expect(app.path()).toBe('/u/taras'))
    await counted(3)
    expect(text('one')).toBeNull()
    // One of another wall is none of these.
    await go('/p/p3')
    await remove()
    await waitFor(() => expect(app.path()).toBe('/u/taras'))
    await counted(3)
  })
})

describe('one’s own page', () => {
  const appearance = profileOf('olena', HOST).appearance

  test('leads to what can be changed and seen on it', async () => {
    const counts = { posts: 0, groups: 1, friends: 86, photos: 2, stickerPacks: 0 }
    const { app } = await openOwn({ counts }, { answers: { 'GET /profiles/me/albums': albumsOf(), 'GET /sticker-packs/mine': packsOf([]) } })
    expect(header().title).toBe('My page')
    expect(text('Profile visible to: everyone')).toBeOnTheScreen()
    expect(page().queryByRole('button', { name: 'Write' })).toBeNull()
    for (const [name, path] of [
      ['Customize', '/me/edit#appearance'],
      ['Edit', '/me/edit#about'],
      ['0 sticker packs', '/me/stickers'],
      ['2 photos', '/me/photos'],
    ]) {
      await press(name)
      expect(app.path()).toBe(path)
      await goBack()
    }
    await press('86 friends')
    expect(app.path()).toBe('/friends')
  })

  test('says that the wall is closed', async () => {
    await openOwn({ permissions: { post: false } })
    expect(text('You have closed your wall: no new posts will appear here.')).toBeOnTheScreen()
  })

  test('counts a new post, and its photos, which are read again', async () => {
    const media = [pictureOf('m1'), pictureOf('m2')]
    const { server } = await openOwn(
      { appearance, counts: { posts: 0, groups: 0, friends: 0, photos: 1 } },
      {
        answers: {
          'GET /profiles/me/albums': albumsOf({ items: [albumIn('a1', 'Garden', 1)] }),
          'POST /walls/me/posts': postOf({ id: 'p9', author: olena, content: '<p>mine</p>', media }),
        },
      },
    )
    await waitFor(() => expect(link('Garden, 1 photo')).toBeOnTheScreen())
    server.answers['GET /profiles/me/albums'] = albumsOf({ fromPosts: { photoCount: 2, previews: media } })
    await fireEvent(page().getByLabelText('Write on the wall'), 'focus')
    await fireEvent.changeText(page().getByLabelText('Write on the wall'), 'mine')
    await press('Publish')
    await waitFor(() => expect(page().getByRole('header', { name: 'Wall · 1 post' })).toBeOnTheScreen())
    expect(link('3 photos')).toBeOnTheScreen()
    await waitFor(() => expect(link('From posts, 2 photos')).toBeOnTheScreen())
  })

  test('shows the own posts that are still processed, and counts them once they are out', async () => {
    const { server } = await openOwn({}, { answers: { 'GET /pending-posts': { items: [pendingOf(), pendingOf({ id: 'w2', wall: 'taras', text: 'For Taras' })] } } })
    await waitFor(() => expect(text('Soon')).toBeOnTheScreen())
    expect(text('For Taras')).toBeNull()
    Object.assign(server.answers, { 'GET /pending-posts': { items: [] }, 'GET /walls/me/posts': listOf(postOf({ id: 'p9', author: olena, content: '<p>out</p>' })) })
    await act(async () => jest.advanceTimersByTime(1500))
    await waitFor(() => expect(text('out')).toBeOnTheScreen())
    expect(page().getByRole('header', { name: 'Wall · 1 post' })).toBeOnTheScreen()
  })
})

test('all of a page is read again when it is pulled down', async () => {
  const counts = { posts: 1, groups: 0, friends: 0, photos: 1 }
  const { server } = await openTaras(
    { counts },
    { answers: { 'GET /profiles/taras/albums': albumsOf({ items: [albumIn('a1', 'Garden', 1)] }), 'GET /walls/taras/posts': listOf(postOf()) } },
  )
  await waitFor(() => expect(link('Garden, 1 photo')).toBeOnTheScreen())
  Object.assign(server.answers, {
    'GET /profiles/taras': tarasIs({ counts: { ...counts, posts: 2 }, summary: 'New words' }),
    'GET /profiles/taras/albums': albumsOf({ items: [albumIn('a1', 'Garden', 9)] }),
    'GET /walls/taras/posts': listOf(postOf({ id: 'p2', content: '<p>newer</p>' }), postOf()),
  })
  server.asked.length = 0
  await pull()
  await waitFor(() => expect(text('New words')).toBeOnTheScreen())
  await waitFor(() => expect(link('Garden, 9 photos')).toBeOnTheScreen())
  expect(text('newer')).toBeOnTheScreen()
  expect(page().getByRole('header', { name: 'Wall · 2 posts' })).toBeOnTheScreen()
  expect(server.requests().toSorted()).toEqual(['GET /profiles/taras', 'GET /profiles/taras/albums', 'GET /walls/taras/posts?limit=20'])
})

test('a pull that fails says why, and what the page shows stays', async () => {
  const { server } = await openTaras({ summary: 'Weaves baskets.' })
  server.answers['GET /profiles/taras'] = offline
  await pull()
  await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
  expect(text('Weaves baskets.')).toBeOnTheScreen()
})

test('its bar says whose page it is', async () => {
  await openTaras()
  expect(header().title).toBe('Taras')
})
