import type { Language } from '@pletyvo/i18n'
import type { AlbumList, PostPhoto, ProfileView } from '@pletyvo/types'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { albumIn, albumOf, albumsOf } from '../../test/albums'
import { go, goBack, header, openApp, page, press, pull, signedInBefore, type } from '../../test/app'
import { phone } from '../../test/phone'
import { personPage, pictureOf, taras } from '../../test/posts'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { cursorsPut, readerAt } from '../../test/show'

type Open = { language?: Language; answers?: Answers }

async function openPage(path: string, { language, answers = {} }: Open) {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp({ language })
  server.asked.length = 0
  await go(path)
  return { server, app }
}
const LIST = 'GET /profiles/taras/albums'
const OWN_LIST = 'GET /profiles/me/albums'
/** Taras's photos, as Olena sees them. */
const openTaras = (list: Partial<AlbumList> = {}, { answers, ...rest }: Open = {}) =>
  openPage('/u/taras/photos', { ...rest, answers: { ...personPage(taras), [LIST]: albumsOf(list), ...answers } })
/** Olena's own. */
const openOwn = (list: Partial<AlbumList> = {}, { answers, ...rest }: Open = {}) =>
  openPage('/me/photos', { ...rest, answers: { [OWN_LIST]: albumsOf({ canCreate: true, ...list }), ...answers } })

const text = (words: string | RegExp) => page().queryByText(words)
const link = (name: string | RegExp) => page().queryByRole('link', { name })
const button = (name: string | RegExp) => page().queryByRole('button', { name })
/** The pictures in a part of the page. */
const pictures = (inside: ReturnType<typeof page>['getByRole'] extends (...args: never[]) => infer Part ? Part : never) =>
  inside.queryAll(({ props }) => props.testID === 'picture').map(({ props }) => [props.source].flat()[0].uri as string)

describe('a person’s photos', () => {
  const some = {
    items: [albumIn('a1', 'Summer', 5), albumIn('a2', 'Sea', 1), albumIn('a3', 'Plans', 0)],
    fromPosts: { photoCount: 4, previews: [pictureOf('post')] },
  }

  test('show whole, once the person and the albums are there', async () => {
    const answer = later<AlbumList>()
    await openTaras({}, { answers: { [LIST]: answer.answer } })
    expect(text('Loading…')).toBeOnTheScreen()
    expect(header().title).toBe('Photos')
    await act(async () => answer.come(albumsOf(some)))
    expect(header().title).toBe('Taras · photos')
    expect(text('10 photos in 4 albums')).toBeOnTheScreen()
    expect(link('Summer, 5 photos · updated December 3')).toBeOnTheScreen()
    expect(link('Plans, 0 photos · updated December 3')).toBeOnTheScreen()
    // Only their own can be added to.
    expect(button('New album')).toBeNull()
  })

  test('can’t be loaded, and are asked for again', async () => {
    const { server } = await openTaras({}, { answers: { [LIST]: offline } })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers[LIST] = albumsOf(some)
    await press('Try again')
    await waitFor(() => expect(link(/^Summer, /)).toBeOnTheScreen())
  })

  test('are of nobody the server knows', async () => {
    const gone = refuse(404, 'PROFILE_NOT_FOUND')
    await openTaras({}, { answers: { 'GET /profiles/taras': gone, [LIST]: gone } })
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
  })

  test('are shown no longer once the person has hidden them', async () => {
    const { server } = await openTaras(some)
    server.answers[LIST] = refuse(404, 'PROFILE_NOT_FOUND')
    await pull()
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
    expect(link(/^Summer, /)).toBeNull()
  })

  test('are in albums and in posts, each on a page of its own', async () => {
    const { app } = await openTaras(some, { answers: { 'GET /albums/a2': albumOf([], { title: 'Sea' }), 'GET /profiles/taras/photos': { items: [], nextCursor: null } } })
    await press('Sea, 1 photo · updated December 3')
    expect(app.path()).toMatch(/^\/albums\/a2\b/)
    await goBack()
    await press('From posts, 4 photos · updates on its own')
    expect(app.path()).toBe('/u/taras/photos/posts')
  })

  test('are there in three pictures of an album, or in its cover alone', async () => {
    await openTaras(some)
    const small = (id: string) => `https://pletyvo.net.ua/media/${id}-small.webp`
    expect(pictures(page().getByRole('link', { name: /^Summer/ }))).toEqual(['a1 1', 'a1 2', 'a1 3'].map(small))
    expect(pictures(page().getByRole('link', { name: /^Sea/ }))).toEqual([small('a2 1')])
    expect(pictures(page().getByRole('link', { name: /^Plans/ }))).toEqual([])
  })

  test('are two albums in a row, and one where the text is so large that its words would break', async () => {
    /** The list puts each of them into a part as wide as its column. */
    const width = () => StyleSheet.flatten(page().getByRole('link', { name: /^Summer/ }).parent?.parent?.props.style).width as number
    phone.window({ fontScale: 1 })
    await openTaras(some)
    const narrow = width()
    await act(async () => phone.window({ fontScale: 2 }))
    expect(width()).toBe(narrow * 2)
  })

  test('open in the viewer from among the newest, with their captions', async () => {
    const recent = (id: string, caption: string | null) => ({ image: pictureOf(id), albumId: 'a1', postId: null, caption, at: '' })
    const { app } = await openTaras({ ...some, recent: [recent('r1', null), recent('r2', 'By the sea')] })
    expect(page().getByRole('header', { name: 'Recent' })).toBeOnTheScreen()
    await press('Open photo 2 of 2')
    expect(app.path()).toBe('/photo')
    for (const words of ['Taras', '@taras@pletyvo.net.ua', 'By the sea', '2 of 2']) expect(text(words)).toBeOnTheScreen()
  })

  test('are none yet', async () => {
    await openTaras()
    expect(text('No albums yet.')).toBeOnTheScreen()
    expect(text(/ in 0 albums/)).toBeNull()
    expect(page().queryByRole('header', { name: 'Recent' })).toBeNull()
  })

  test('are counted in Ukrainian, too', async () => {
    await openTaras(some, { language: 'uk' })
    expect(header().title).toBe('Taras · фото')
    expect(text('10 фото в 4 альбомах')).toBeOnTheScreen()
  })
})

describe('one’s own photos', () => {
  test('begin with an album', async () => {
    const { app, server } = await openOwn({}, { answers: { 'POST /albums': albumOf([], { id: 'new', title: 'Kiln day' }), 'GET /albums/new': albumOf([], { id: 'new', title: 'Kiln day' }) } })
    expect(header().title).toBe('Photos')
    expect(text('Nothing here yet. Make an album to keep photos together.')).toBeOnTheScreen()
    await cursorsPut()
    await press('New album')
    expect(page().getByRole('header', { name: 'New album' })).toBeOnTheScreen()
    expect(await cursorsPut()).toEqual(['Name'])
    expect(text('The album is seen by the same people as your profile.')).toBeOnTheScreen()
    expect(button('Create')).toBeDisabled()
    expect(button('Delete album')).toBeNull()
    await type('Name', '  Kiln day ')
    await fireEvent(page().getByLabelText('Name'), 'submitEditing')
    expect(await cursorsPut()).toEqual(['Description (optional)'])
    await type('Description (optional)', 'What came out of it')
    await press('Create')
    await waitFor(() => expect(app.path()).toBe('/albums/new'))
    expect(server.sent('POST /albums')).toEqual({ title: 'Kiln day', description: 'What came out of it' })
    expect(phone.sheets()).toBe(0)
    // Another one that isn't made after all opens nothing.
    await goBack()
    await press('New album')
    await press('Close')
    expect(app.path()).toBe('/me/photos')
  })

  test.each([
    ['Name', 100],
    ['Description (optional)', 500],
  ])('begin with an album whose words fit: %s', async (field, most) => {
    await openOwn()
    await press('New album')
    await type('Name', 'Kiln day')
    await type(field, ` ${'й'.repeat(most)} `)
    expect(button('Create')).toBeEnabled()
    await type(field, 'й'.repeat(most + 1))
    expect(text(`${most + 1} / ${most}`)).toBeOnTheScreen()
    expect(button('Create')).toBeDisabled()
  })

  test('stay with what was written when an album can’t be made', async () => {
    const { app } = await openOwn({}, { answers: { 'POST /albums': refuse(409, 'TOO_MANY_ALBUMS', 'You have 100 albums already.') } })
    await press('New album')
    await type('Name', 'Kiln day')
    await press('Create')
    await waitFor(() => expect(text('You have 100 albums already.')).toBeOnTheScreen())
    expect(page().getByLabelText('Name').props.value).toBe('Kiln day')
    expect(app.path()).toBe('/me/photos')
    // Another one starts anew.
    await press('Close')
    await press('New album')
    expect(page().getByLabelText('Name').props.value).toBe('')
    expect(text('You have 100 albums already.')).toBeNull()
  })

  test('show what has changed when one comes back to them', async () => {
    const { server } = await openOwn({ items: [albumIn('a1', 'Summer', 5)] }, { answers: { 'GET /albums/a1': albumOf() } })
    await press('Summer, 5 photos · updated December 3')
    server.answers[OWN_LIST] = albumsOf({ canCreate: true, items: [albumIn('a1', 'Summer', 6)] })
    await goBack()
    await waitFor(() => expect(link('Summer, 6 photos · updated December 3')).toBeOnTheScreen())
  })
})

describe('the photos of someone’s posts', () => {
  const of = (postId: string, id: string, altText: string | null = null): PostPhoto => ({ image: pictureOf(id, { altText }), postId, createdAt: '' })
  const PHOTOS = 'GET /profiles/taras/photos'
  const openPosts = (items: PostPhoto[], nextCursor: string | null = null, { answers, ...rest }: Open & { view?: Partial<ProfileView> } = {}) =>
    openPage('/u/taras/photos/posts', { ...rest, answers: { ...personPage(taras), [PHOTOS]: { items, nextCursor }, ...answers } })

  test('gather themselves, and open in the viewer', async () => {
    const { app } = await openPosts([of('p2', 'x', 'A cat'), of('p1', 'y')])
    expect(header().title).toBe('Taras · photos')
    expect(page().getByRole('header', { name: 'From posts' })).toBeOnTheScreen()
    expect(text('Pictures from this person’s posts on their wall.')).toBeOnTheScreen()
    expect(button('Show more')).toBeNull()
    expect(button('A cat')).toBeOnTheScreen()
    await press('Open photo 2 of 2')
    expect(app.path()).toBe('/photo')
    expect(text('2 of 2')).toBeOnTheScreen()
  })

  test('are told apart when one is in two posts', async () => {
    await openPosts([of('p2', 'x'), of('p1', 'x')])
    expect(button('Open photo 1 of 2')).toBeOnTheScreen()
    expect(button('Open photo 2 of 2')).toBeOnTheScreen()
  })

  test('are shown a page at a time, and a screen reader goes on from the first of the next', async () => {
    const { server } = await openPosts([of('p2', 'x')], 'p2')
    server.answers[`${PHOTOS}?limit=10&cursor=p2`] = offline
    await press('Show more')
    await waitFor(() => expect(button('Try again')).toBeOnTheScreen())
    server.answers[`${PHOTOS}?limit=10&cursor=p2`] = { items: [of('p1', 'y')], nextCursor: null }
    await press('Try again')
    await waitFor(() => expect(button('Open photo 2 of 2')).toBeOnTheScreen())
    expect(button('Show more')).toBeNull()
    await readerAt('Open photo 2 of 2')
  })

  test('are none yet', async () => {
    await openPosts([])
    expect(text('No photos here yet.')).toBeOnTheScreen()
  })

  test('are read again when the page is pulled down, which says why it couldn’t be', async () => {
    const { server } = await openPosts([of('p1', 'y')])
    server.answers[PHOTOS] = offline
    await pull()
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(button('Open photo 1 of 1')).toBeOnTheScreen()
    server.answers[PHOTOS] = { items: [of('p2', 'x'), of('p1', 'y')], nextCursor: null }
    await pull()
    await waitFor(() => expect(button('Open photo 1 of 2')).toBeOnTheScreen())
    expect(text(/^Can't reach the server\./)).toBeNull()
  })

  test('of one’s own can’t be changed', async () => {
    await openPage('/me/photos/posts', { answers: { 'GET /profiles/me/photos': { items: [], nextCursor: null } } })
    expect(header().title).toBe('Photos')
    expect(text(/^Pictures from your posts on your wall\. This album fills itself/)).toBeOnTheScreen()
  })

  test('are of nobody the server knows', async () => {
    const gone = refuse(404, 'PROFILE_NOT_FOUND')
    await openPosts([], null, { answers: { 'GET /profiles/taras': gone, [PHOTOS]: gone } })
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
  })
})

