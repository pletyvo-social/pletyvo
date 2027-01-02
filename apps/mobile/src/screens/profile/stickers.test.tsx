import type { Language } from '@pletyvo/i18n'
import type { GroupView, Pack } from '@pletyvo/types'
import { act, waitFor } from '@testing-library/react-native'
import { getByGestureTestId } from 'react-native-gesture-handler/jest-utils'
import { go, goBack, header, openApp, page, press, pull, signedInBefore } from '../../test/app'
import { collected, packOf, packsOf, stickerIn } from '../../test/packs'
import { personPage, taras } from '../../test/posts'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { readerAt, readerTold } from '../../test/show'
import { sorter } from '../../test/touch'

const MINE = 'GET /sticker-packs/mine'
const ORDER = 'PUT /sticker-packs/collection/order'

const forest = packOf('forest', 'Forest', [stickerIn('owl', 'Owl'), stickerIn('fox', 'Fox'), stickerIn('oak'), stickerIn('elk')])
const birds = collected('birds', 'Birds')
const sea = collected('sea', 'Sea', { visibility: 'friends' })
const tea = collected('tea', 'Tea')

async function open(path: string, answers: Answers, language?: Language) {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp({ language })
  await go(path)
  return { server, app }
}
/** Olena's own packs, and those she collected. */
const openMine = (packs: Pack[], more: Answers = {}, language?: Language) => open('/me/stickers', { [MINE]: packsOf(packs), ...more }, language)

const text = (words: string | RegExp) => page().queryByText(words)
const button = (name: string | RegExp) => page().queryByRole('button', { name })
/** The headings of the page, one after another. */
const headings = () => page().getAllByRole('header').map(words)
type Part = ReturnType<ReturnType<typeof page>['getByText']>
const words = (part: Part): string => part.children.map((child) => (typeof child === 'string' ? child : words(child))).join('')
/** The packs of the collection, in the order they stand in. */
const order = () =>
  page()
    .queryAllByRole('button', { name: /^Pack “.*” actions$/ })
    .map(({ props }) => /“(.*)”/.exec(props.accessibilityLabel)![1])
const choose = async (pack: string, what: string) => {
  await press(`Pack “${pack}” actions`)
  await press(what)
}

describe('one’s own packs', () => {
  test('say who can open them and how many stickers they hold', async () => {
    const home = packOf('home', 'Home', undefined, { visibility: 'private' })
    const { app } = await openMine([forest, home], { 'GET /sticker-packs/forest': forest })
    expect(header().title).toBe('My stickers')
    expect(headings()).toEqual(['My stickers · 2', 'My collection'])
    expect(button('Forest. Everyone. Stickers: 4')).toBeOnTheScreen()
    expect(button('Home. Only me. Stickers: 1')).toBeOnTheScreen()
    // Three are enough to know a pack by.
    expect(page().getAllByTestId('sticker', { includeHiddenElements: true }).map(({ props }) => props.source[0].uri)).toEqual([
      'https://pletyvo.net.ua/media/owl-small.webp',
      'https://pletyvo.net.ua/media/fox-small.webp',
      'https://pletyvo.net.ua/media/oak-small.webp',
      'https://pletyvo.net.ua/media/home-1-small.webp',
    ])
    await press('Edit pack: Forest')
    expect(app.path()).toMatch(/^\/stickers\/forest\/edit\b/)
  })

  test('are made on a page of their own', async () => {
    const { app } = await openMine([])
    expect(text('No stickers here yet.')).toBeOnTheScreen()
    await press('New pack')
    expect(app.path()).toBe('/me/stickers/new')
  })

  test('are read again when the page is pulled, and when one comes back to it', async () => {
    const { server } = await openMine([forest])
    server.answers[MINE] = packsOf([{ ...forest, name: 'Woods' }])
    await pull()
    await waitFor(() => expect(button('Woods. Everyone. Stickers: 4')).toBeOnTheScreen())
    await press('New pack')
    server.answers[MINE] = packsOf([forest, packOf('new', 'New')])
    await goBack()
    await waitFor(() => expect(button('New. Everyone. Stickers: 1')).toBeOnTheScreen())
  })

  test('can’t be loaded, and are asked for again', async () => {
    const { server } = await openMine([], { [MINE]: offline })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers[MINE] = packsOf([forest])
    await press('Try again')
    await waitFor(() => expect(button('Forest. Everyone. Stickers: 4')).toBeOnTheScreen())
  })
})

describe('the collection', () => {
  test('holds packs of others: how they come there, while there are none', async () => {
    const { server } = await openMine([forest])
    expect(text('Open a sticker in a post, comment or message to add its pack here.')).toBeOnTheScreen()
    server.answers[MINE] = packsOf([forest, birds])
    await pull()
    await waitFor(() => expect(button('Birds. Everyone. Stickers: 1')).toBeOnTheScreen())
    expect(button('Edit pack: Birds')).toBeNull()
    expect(text(/^Open a sticker in a post/)).toBeNull()
    // One alone has no order.
    expect(text('Hold a pack and drag it to change the order.')).toBeNull()
  })

  test('is put into another order by dragging', async () => {
    const { server } = await openMine([forest, birds, sea, tea], { [ORDER]: null })
    expect(text('Hold a pack and drag it to change the order.')).toBeOnTheScreen()
    const finger = await sorter(page(), { width: 300, height: 60 })
    await finger.move([20, 20], [20, 90])
    expect(order()).toEqual(['Sea', 'Birds', 'Tea'])
    await waitFor(() => expect(server.sent(ORDER)).toEqual({ packIds: ['sea', 'birds', 'tea'] }))
  })

  test('goes back to the order it had when that can’t be saved, and says why until one has read it', async () => {
    await openMine([birds, sea], { [ORDER]: offline })
    const finger = await sorter(page(), { width: 300, height: 60 })
    await finger.move([20, 20], [20, 90])
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(order()).toEqual(['Birds', 'Sea'])
    await press('Close')
    expect(text(/^Can't reach the server\./)).toBeNull()
  })

  test('has the same in a menu, for whoever doesn’t drag', async () => {
    const { server } = await openMine([birds, sea, tea], { [ORDER]: null })
    await press('Pack “Birds” actions')
    expect(button('Move earlier')).toBeNull()
    await press('Move later')
    expect(order()).toEqual(['Sea', 'Birds', 'Tea'])
    await waitFor(() => expect(readerTold()).toContain('Birds, 2 / 3'))
    await choose('Tea', 'Move earlier')
    expect(order()).toEqual(['Sea', 'Tea', 'Birds'])
    await press('Pack “Birds” actions')
    expect(button('Move later')).toBeNull()
    await press('Close')
    await waitFor(() => expect(server.sent(ORDER)).toEqual({ packIds: ['sea', 'tea', 'birds'] }))
  })

  test('lets a pack go: a screen reader goes on from the next one', async () => {
    const answer = later<null>()
    const { server } = await openMine([birds, sea], { 'DELETE /sticker-packs/birds/collection': answer.answer })
    await choose('Birds', 'Remove from collection')
    expect(button('Pack “Sea” actions')).toBeDisabled()
    expect(getByGestureTestId('sortable')).toMatchObject({ config: { enabled: false } })
    await act(async () => answer.come(null))
    expect(order()).toEqual(['Sea'])
    await readerAt('Pack “Sea” actions')
    expect(readerTold()).toContain('Removed from your collection.')

    server.answers['DELETE /sticker-packs/sea/collection'] = offline
    await choose('Sea', 'Remove from collection')
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(order()).toEqual(['Sea'])
  })

  test('keeps a pack that doesn’t open any more until one takes it out', async () => {
    await openMine([collected('gone', 'Gone', { available: false, stickers: [] })], { 'DELETE /sticker-packs/gone/collection': null })
    expect(text('This pack is unavailable.')).toBeOnTheScreen()
    expect(button(/^Gone/)).toBeNull()
    await press('Pack actions')
    await press('Remove from collection')
    await waitFor(() => expect(text('This pack is unavailable.')).toBeNull())
    expect(text('Open a sticker in a post, comment or message to add its pack here.')).toBeOnTheScreen()
    await readerAt('My collection')
  })
})

describe('the packs of others', () => {
  const ofTaras = 'GET /profiles/taras/sticker-packs'

  test('are only to look at', async () => {
    await open('/u/taras/stickers', { ...personPage(taras), [ofTaras]: packsOf([packOf('birds', 'Birds', undefined, { mine: false, canEdit: false })]) })
    expect(header().title).toBe('@taras')
    expect(headings()).toEqual(['Stickers · 1'])
    expect(button('Birds. Everyone. Stickers: 1')).toBeOnTheScreen()
    for (const name of ['New pack', 'Edit pack: Birds', /actions$/]) expect(button(name)).toBeNull()
  })

  test('aren’t there with a person who isn’t', async () => {
    await open('/u/taras/stickers', { [ofTaras]: refuse(404, 'PROFILE_NOT_FOUND') })
    await waitFor(() => expect(text('This page was not found.')).toBeOnTheScreen())
  })
})

describe('the packs of a group', () => {
  const ofChoir = 'GET /groups/choir/sticker-packs'
  const choir = (role?: string, status = 'active') => ({ slug: 'choir', name: 'Choir', membership: role ? { status, role } : null }) as unknown as GroupView
  const packs = packsOf([packOf('songs', 'Songs', undefined, { owner: 'choir', visibility: 'members', mine: false })])

  test('are for its members, and its moderators make new ones', async () => {
    const answers = { 'GET /groups/choir': choir('moderator'), [ofChoir]: packs, 'GET /sticker-packs/mine': packsOf([]) }
    const { app } = await open('/g/choir/stickers', answers)
    expect(header().title).toBe('Choir')
    expect(headings()).toEqual(['Group stickers · 1'])
    expect(text('Only group members can use these stickers.')).toBeOnTheScreen()
    expect(button('Songs. Members only. Stickers: 1')).toBeOnTheScreen()
    await press('New pack')
    expect(app.path()).toMatch(/^\/g\/choir\/stickers\/new\b/)
  })

  test.each([
    ['a member', choir('member')],
    ['someone who has not joined yet', choir('moderator', 'invited')],
    ['someone else', choir()],
  ])('are only to look at for %s', async (_who, group) => {
    await open('/g/choir/stickers', { 'GET /groups/choir': group, [ofChoir]: packs })
    expect(button('Songs. Members only. Stickers: 1')).toBeOnTheScreen()
    expect(button('New pack')).toBeNull()
  })

  test('are read again when the page is pulled, and with them what one may do', async () => {
    const { server } = await open('/g/choir/stickers', { 'GET /groups/choir': choir('member'), [ofChoir]: packs })
    server.answers['GET /groups/choir'] = choir('owner')
    await pull()
    await waitFor(() => expect(button('New pack')).toBeOnTheScreen())
  })

  test('aren’t there with a group that isn’t', async () => {
    const missing = refuse(404, 'GROUP_NOT_FOUND')
    await open('/g/choir/stickers', { 'GET /groups/choir': missing, [ofChoir]: missing })
    await waitFor(() => expect(text('This group was not found.')).toBeOnTheScreen())
  })
})

test('the page speaks Ukrainian, too', async () => {
  await openMine([forest, birds, sea], {}, 'uk')
  expect(header().title).toBe('Мої наліпки')
  expect(headings()).toEqual(['Мої наліпки · 1', 'Моя колекція'])
  expect(button('Forest. Усі. Наліпки: 4')).toBeOnTheScreen()
  expect(text('Утримуйте пак і перетягуйте, щоб змінити порядок.')).toBeOnTheScreen()
  await press('Дії з паком «Birds»')
  expect(button('Перемістити ближче до кінця')).toBeOnTheScreen()
})
