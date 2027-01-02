import type { ActorSummary, Pack } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { go, openApp, page, press, signedInBefore, type } from '../../test/app'
import { packOf, packsOf, stickerIn } from '../../test/packs'
import { ForOlena, showPage } from '../../test/page'
import { commentOf, olena, pageOf, personPage, postOf, sharedOf, taras } from '../../test/posts'
import { type Answers, later, offline, profileOf, refuse, serve } from '../../test/server'
import { readerAt, readerTold } from '../../test/show'
import { SentSticker } from '../posts/SentSticker'

const PACK = 'GET /stickers/owl'
const COLLECT = 'PUT /sticker-packs/forest/collection'

const owl = stickerIn('owl', 'Owl')
const forest = packOf('forest', 'Forest', [owl, stickerIn('fox', 'Fox'), stickerIn('oak')], { owner: 'taras', mine: false, canEdit: false })
const closed = (more: Partial<Pack>) => ({ ...forest, available: false, stickers: [], ...more })

type Options = { author?: ActorSummary; admin?: boolean; answers?: Answers }

/** The page of a post that is an owl, whose pack answers so. */
async function openPost(pack: Answers[typeof PACK] = forest, { author = taras, admin = false, answers }: Options = {}) {
  signedInBefore()
  const server = serve({
    ...pageOf(postOf({ content: '', sticker: owl, author })),
    [PACK]: pack,
    'GET /profiles/me': profileOf('olena', 'pletyvo.net.ua', { admin }),
    ...answers,
  })
  const app = await openApp()
  await go('/p/p1')
  return { server, app }
}

const text = (words: string | RegExp) => page().queryByText(words)
const button = (name: string | RegExp) => page().queryByRole('button', { name })
/** What heads the sheet, or null while none is open. */
const sheet = () => (screen.queryByTestId('open sheet') ? (page().getAllByRole('header')[0]!.props.children as string) : null)

describe('the pack of a sticker in a post', () => {
  test('opens with that sticker looked at, and the others beside it', async () => {
    await openPost()
    await press('Owl')
    expect(sheet()).toBe('Forest')
    expect(button('Owl')).toBeSelected()
    expect(button('Fox')).not.toBeSelected()
    expect(button('Sticker')).toBeOnTheScreen()
    expect(text('Owl')).toBeOnTheScreen()
    // Its caption stands beside it: a screen reader reads that once.
    expect(page().queryByRole('image', { name: 'Owl' })).toBeNull()
    await press('Fox')
    expect(button('Fox')).toBeSelected()
    expect(text('Owl')).toBeNull()
    expect(text('Fox')).toBeOnTheScreen()
    await press('Sticker')
    expect(page().getByRole('image', { name: 'Sticker' })).toBeOnTheScreen()
    // It isn't one's own.
    expect(button('Edit pack')).toBeNull()
  })

  test('goes into one’s collection, and out of it', async () => {
    const answer = later<null>()
    const { server } = await openPost(forest, { answers: { [COLLECT]: answer.answer, 'DELETE /sticker-packs/forest/collection': null } })
    await press('Owl')
    await press('Add to collection')
    expect(button('Add to collection')).toBeDisabled()
    server.answers[PACK] = { ...forest, inCollection: true }
    await act(async () => answer.come(null))
    expect(button('Remove from collection')).toBeEnabled()
    await waitFor(() => expect(readerTold()).toContain('Added to your collection.'))
    server.answers[PACK] = forest
    await press('Remove from collection')
    await waitFor(() => expect(button('Add to collection')).toBeEnabled())
    await waitFor(() => expect(readerTold()).toContain('Removed from your collection.'))
  })

  test('says why it couldn’t be collected', async () => {
    await openPost(forest, { answers: { [COLLECT]: offline } })
    await press('Owl')
    await press('Add to collection')
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(button('Add to collection')).toBeEnabled()
    expect(readerTold()).not.toContain('Added to your collection.')
  })

  test('leads to whoever made it', async () => {
    const { app } = await openPost(forest, { answers: personPage(taras) })
    await press('Owl')
    await press('@taras')
    expect(sheet()).toBeNull()
    expect(app.path()).toMatch(/^\/u\/taras\b/)
  })

  test('can’t be loaded, and is asked for again', async () => {
    const { server } = await openPost(offline)
    await press('Owl')
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(sheet()).toBe('Stickers')
    // The sticker itself is known.
    expect(page().getByRole('image', { name: 'Owl' })).toBeOnTheScreen()
    server.answers[PACK] = forest
    await press('Try again')
    await waitFor(() => expect(sheet()).toBe('Forest'))
  })

  test.each([
    ['was deleted', closed({ deleted: true, canEdit: true }), 'This pack was deleted.'],
    ['is for friends', closed({ visibility: 'friends' }), 'Only the owner’s friends can open this pack.'],
    ['is for its owner', closed({ visibility: 'private' }), 'This pack is unavailable.'],
  ])('says why it doesn’t open: it %s', async (_why, pack, words) => {
    await openPost(pack)
    await press('Owl')
    expect(text(words)).toBeOnTheScreen()
    expect(page().getByRole('image', { name: 'Owl' })).toBeOnTheScreen()
    for (const name of ['Add to collection', 'Edit pack', '@taras']) expect(page().queryByRole(/^(button|link)$/, { name })).toBeNull()
  })

  test('leads to the group whose members alone can open it', async () => {
    const { app } = await openPost(closed({ visibility: 'members', owner: 'choir' }))
    await press('Owl')
    expect(text('Only group members can use these stickers.')).toBeOnTheScreen()
    await press('@choir')
    expect(app.path()).toMatch(/^\/g\/choir\b/)
  })
})

describe('a sticker', () => {
  test('of one’s own is only a picture', async () => {
    await openPost(forest, { author: olena })
    expect(page().getByRole('image', { name: 'Owl' })).toBeOnTheScreen()
    expect(button('Owl')).toBeNull()
  })

  test('in a comment and in a shared post opens its pack too', async () => {
    const shared = postOf({ content: '', share: { post: sharedOf({ author: taras, content: '', sticker: owl }) } })
    await openPost(forest, { answers: pageOf(shared, commentOf({ content: '', sticker: stickerIn('fox', 'Fox') })) })
    await press('Owl')
    expect(sheet()).toBe('Forest')
    await press('Close')
    expect(button('Fox')).toBeOnTheScreen()
  })

  test('from another server is all there is to see', async () => {
    serve()
    await showPage(
      <ForOlena>
        <SentSticker item={{ id: '01a2c998-5790-7094-a848-e7cb89426069', caption: 'Heron' }} sender="https://example.org/users/marko" />
      </ForOlena>,
    )
    await fireEvent.press(screen.getByRole('button', { name: 'Heron' }))
    expect(sheet()).toBe('Sticker')
    expect(text('This pack is on another server. You can’t collect it yet.')).toBeOnTheScreen()
    expect(page().getByRole('image', { name: 'Heron' })).toBeOnTheScreen()
  })
})

describe('an administrator', () => {
  const [TAKE_ONE, TAKE_ALL] = ['Permanently remove selected sticker…', 'Permanently remove pack…']

  test('takes a sticker down for good, with a reason if there is one', async () => {
    const { server } = await openPost(forest, { admin: true, answers: { 'DELETE /admin/stickers/fox': null } })
    await press('Owl')
    await press('Fox')
    await press(TAKE_ONE)
    expect(sheet()).toBe('Remove this sticker for good?')
    await press('Cancel')
    await readerAt(TAKE_ONE)
    await press(TAKE_ONE)
    await readerAt('The files will be deleted for good, including stickers already sent.')
    expect(text('The files will be deleted for good, including stickers already sent.')).toBeOnTheScreen()
    expect(page().getByRole('image', { name: 'Fox' })).toBeOnTheScreen()
    await type('Reason (optional)', 'Spam')
    await press('Remove')
    await waitFor(() => expect(sheet()).toBeNull())
    expect(server.sent('DELETE /admin/stickers/fox')).toEqual({ reason: 'Spam' })
  })

  test('takes the whole pack down, or thinks better of it', async () => {
    const { server } = await openPost(closed({ visibility: 'private' }), { admin: true, answers: { 'DELETE /admin/sticker-packs/forest': refuse(403, 'FORBIDDEN', 'Not you.') } })
    await press('Owl')
    await press(TAKE_ALL)
    expect(sheet()).toBe('Remove this pack for good?')
    await press('Cancel')
    expect(sheet()).toBe('Forest')
    await readerAt(TAKE_ALL)
    await press(TAKE_ALL)
    await press('Remove')
    await waitFor(() => expect(text('Not you.')).toBeOnTheScreen())
    // That was said of the first try.
    await press('Cancel')
    await press(TAKE_ALL)
    expect(text('Not you.')).toBeNull()
    server.answers['DELETE /admin/sticker-packs/forest'] = null
    await press('Remove')
    await waitFor(() => expect(sheet()).toBeNull())
    expect(server.sent('DELETE /admin/sticker-packs/forest')).toEqual({ reason: '' })
  })

  test('opens a sticker of their own, too', async () => {
    await openPost(forest, { author: olena, admin: true })
    await press('Owl')
    expect(button(TAKE_ALL)).toBeOnTheScreen()
  })

  test('is nobody else', async () => {
    await openPost()
    await press('Owl')
    for (const name of [TAKE_ONE, TAKE_ALL]) expect(button(name)).toBeNull()
  })
})

describe('a pack in a list', () => {
  const mine = packOf('home', 'Home', [stickerIn('cat', 'Cat')])
  const LIST = 'GET /sticker-packs/mine'

  async function openList(more: Answers = {}) {
    signedInBefore()
    const birds = packOf('birds', 'Birds', [stickerIn('tit', 'Tit')], { owner: 'taras', mine: false, canEdit: false, inCollection: true })
    const server = serve({ [LIST]: packsOf([mine, birds]), 'GET /sticker-packs/home': mine, 'GET /sticker-packs/birds': birds, ...more })
    const app = await openApp()
    await go('/me/stickers')
    return { server, app }
  }

  test('opens without a sticker looked at; one’s own is changed from there', async () => {
    const { app } = await openList()
    await press('Home. Everyone. Stickers: 1')
    expect(sheet()).toBe('Home')
    expect(button('Cat')).not.toBeSelected()
    expect(button('Add to collection')).toBeNull()
    expect(button('Permanently remove pack…')).toBeNull()
    await press('Edit pack')
    expect(app.path()).toMatch(/^\/stickers\/home\/edit\b/)
  })

  test('is read again there once it is collected no more', async () => {
    const { server } = await openList({ 'DELETE /sticker-packs/birds/collection': null })
    await press('Birds. Everyone. Stickers: 1')
    server.answers[LIST] = packsOf([mine])
    server.answers['GET /sticker-packs/birds'] = packOf('birds', 'Birds', undefined, { owner: 'taras', mine: false, canEdit: false })
    await press('Remove from collection')
    await waitFor(() => expect(button('Add to collection')).toBeOnTheScreen())
    await press('Close')
    expect(button('Birds. Everyone. Stickers: 1')).toBeNull()
  })
})
