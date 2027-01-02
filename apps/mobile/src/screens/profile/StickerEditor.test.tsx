import type { Language } from '@pletyvo/i18n'
import type { Pack } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import { go, goBack, header, openApp, page, press, signedInBefore, type } from '../../test/app'
import { packOf, packsOf, stickerIn } from '../../test/packs'
import { type OnPhone, phone } from '../../test/phone'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { readerAt, readerTold } from '../../test/show'
import { sorter } from '../../test/touch'

const MINE = 'GET /sticker-packs/mine'
const FOREST = 'GET /sticker-packs/forest'
const CHANGE = 'PATCH /sticker-packs/forest'
const DELETE = 'DELETE /sticker-packs/forest'

const forest = (more: Partial<Pack> = {}) =>
  packOf('forest', 'Forest', [stickerIn('owl', 'Owl'), stickerIn('fox', 'Fox'), stickerIn('oak')], { visibility: 'friends', ...more })
const kinds = 'PNG, WebP or GIF · up to 512 × 512 px and 512 KB.'

type Options = { limit?: number; answers?: Answers; language?: Language }

/** The form at this address, opened from one's packs. Uploads are numbered as they come. */
async function openForm(path: string, { limit = 0, answers, language }: Options = {}) {
  let ups = 0
  signedInBefore()
  const server = serve({
    [MINE]: packsOf([], limit),
    'POST /media': () => ({ id: `m${++ups}`, smallUrl: `https://pletyvo.net.ua/media/m${ups}-small.webp` }),
    ...answers,
  })
  const app = await openApp({ language })
  await go('/me/stickers')
  await go(path)
  return { server, app }
}
const openNew = (options?: Options) => openForm('/me/stickers/new', { answers: { 'POST /sticker-packs': null, ...options?.answers }, ...options })
const openForest = ({ answers, ...rest }: Options = {}, pack = forest()) =>
  openForm('/stickers/forest/edit', { answers: { [FOREST]: pack, [CHANGE]: null, [DELETE]: null, ...answers }, ...rest })

const save = () => header().getByRole('button', { name: 'Save' })
const pressSave = () => fireEvent.press(save())
const text = (words: string | RegExp) => page().queryByText(words)
const button = (name: string | RegExp) => page().queryByRole('button', { name })
/** The stickers of the form in their order, by what a screen reader says of each. */
const stickers = () => page().queryAllByRole('button', { name: / \d+ \/ \d+$/ }).map(({ props }) => props.accessibilityLabel as string)
const caption = () => page().getAllByLabelText('Caption').find(({ props }) => 'value' in props)!
const sheet = () => screen.queryByTestId('open sheet') !== null

const file = (name: string, more: Partial<OnPhone> = {}): OnPhone => ({ name, type: 'image/png', size: 1000, width: 512, height: 512, ...more })
async function add(...files: OnPhone[]) {
  phone.chooses(...files)
  await press('Add')
  await press('Choose from the library')
  await act(async () => undefined)
}

describe('a new pack', () => {
  test('is saved once it has a name and a sticker, and is on the page that one comes back to', async () => {
    const { server, app } = await openNew()
    expect(header().title).toBe('New pack')
    expect(save()).toBeDisabled()
    // There is no order yet to speak of.
    expect(text(kinds)).toBeOnTheScreen()
    await add(file('a.png'), file('b.webp', { type: 'image/webp' }))
    expect(phone.pickers()).toEqual([expect.objectContaining({ mediaTypes: ['images'], selectionLimit: 0 })])
    expect(stickers()).toEqual(['Sticker, 1 / 2', 'Sticker, 2 / 2'])
    expect(page().getByRole('header', { name: 'Stickers · 2' })).toBeOnTheScreen()
    expect(readerTold()).toContain('Stickers: 2')
    // The phone keeps no copies.
    expect(phone.copies()).toEqual([])
    expect(save()).toBeDisabled()

    await type('Pack name', 'Birds')
    server.answers[MINE] = packsOf([packOf('birds', 'Birds')])
    await pressSave()
    await waitFor(() => expect(app.path()).toBe('/me/stickers'))
    expect(server.sent('POST /sticker-packs')).toEqual({
      name: 'Birds',
      visibility: 'public',
      stickers: [
        { mediaId: 'm1', caption: '' },
        { mediaId: 'm2', caption: '' },
      ],
    })
    expect(phone.question()).toBeUndefined()
    await waitFor(() => expect(button('Birds. Everyone. Stickers: 1')).toBeOnTheScreen())
  })

  test('is for whom one says', async () => {
    const { server } = await openNew()
    await press('Who can open this pack?, Everyone')
    await press('Only me')
    await add(file('a.png'))
    await type('Pack name', 'Birds')
    await pressSave()
    await waitFor(() => expect(server.sent('POST /sticker-packs')).toMatchObject({ visibility: 'private' }))
  })

  test('of a group is for its members', async () => {
    const { server, app } = await openForm('/g/choir/stickers/new', { answers: { 'POST /groups/choir/sticker-packs': null } })
    expect(header().title).toBe('New pack')
    expect(text('Only group members can use these stickers.')).toBeOnTheScreen()
    expect(button(/^Who can open this pack\?/)).toBeNull()
    await add(file('a.png'))
    await type('Pack name', 'Songs')
    await pressSave()
    await waitFor(() => expect(app.path()).toBe('/me/stickers'))
    expect(server.sent('POST /groups/choir/sticker-packs')).toEqual({ name: 'Songs', stickers: [{ mediaId: 'm1', caption: '' }] })
  })
})

describe('stickers to add', () => {
  test('come from the phone’s library or its files, and not from its camera', async () => {
    await openNew()
    phone.chooses(file('a.gif', { type: 'image/gif' }))
    await press('Add')
    for (const name of ['Take a photo', 'Record a video']) expect(button(name)).toBeNull()
    await press('Choose a file')
    await act(async () => undefined)
    expect(phone.pickers()).toEqual([expect.objectContaining({ type: ['image/png', 'image/webp', 'image/gif'] })])
    expect(stickers()).toEqual(['Sticker, 1 / 1'])
  })

  test('are of the right kind, and only as many as fit', async () => {
    const { server } = await openForest({ limit: 4 })
    expect(page().getByRole('header', { name: 'Stickers · 3 / 4' })).toBeOnTheScreen()
    await add(file('photo.jpg', { type: 'image/jpeg' }), file('big.png', { size: 600_000 }), file('a.png'), file('b.png'))
    expect(phone.pickers()).toEqual([expect.objectContaining({ selectionLimit: 1 })])
    // It is said where they would be, and not as what came of saving.
    const why = within(page().getByTestId('not added'))
    expect(why.getByText('Not added: 3')).toBeOnTheScreen()
    expect(why.getByText(`${kinds} Didn’t fit in the pack — 1`)).toBeOnTheScreen()
    expect(page().getAllByTestId('notice')).toHaveLength(1)
    expect(stickers()).toHaveLength(4)
    expect(server.requests().filter((asked) => asked === 'POST /media')).toHaveLength(1)
    // There is no room for more.
    expect(text('The pack is full.')).toBeOnTheScreen()
    expect(button('Add')).toBeNull()
  })

  test('take a while: how many have gone is in view, and nothing can be saved or lost meanwhile', async () => {
    const answer = later<{ id: string; smallUrl: string }>()
    const { app } = await openForest({ answers: { 'POST /media': answer.answer } })
    await add(file('a.png'), file('b.png'))
    expect(button('Add, 1 / 2')).toBeDisabled()
    expect(text('1 / 2')).toBeOnTheScreen()
    expect(save()).toBeDisabled()
    await goBack()
    expect(phone.question()?.title).toBe('Leave without saving?')
    await phone.answer('Keep editing')
    expect(app.path()).toMatch(/^\/stickers\/forest\/edit\b/)
    await act(async () => answer.come({ id: 'm1', smallUrl: 'https://pletyvo.net.ua/media/m1-small.webp' }))
    await waitFor(() => expect(stickers()).toHaveLength(5))
    expect(save()).toBeEnabled()
  })

  test('wait for the next minute when there were too many in this one', async () => {
    const { server } = await openNew({ answers: { 'POST /media': refuse(429, 'TOO_MANY_REQUESTS') } })
    await add(file('a.png'))
    expect(text('Upload limit reached. Resuming in one minute…')).toBeOnTheScreen()
    server.answers['POST /media'] = { id: 'm1', smallUrl: 'https://pletyvo.net.ua/media/m1-small.webp' }
    await act(async () => jest.advanceTimersByTime(61_000))
    await waitFor(() => expect(stickers()).toEqual(['Sticker, 1 / 1']))
    expect(text(/^Upload limit reached/)).toBeNull()
  })
})

describe('the stickers of a pack', () => {
  test('get a caption in a sheet, and Return leads on to the next one', async () => {
    const { server } = await openForest()
    expect(stickers()).toEqual(['Owl, 1 / 3', 'Fox, 2 / 3', 'Sticker, 3 / 3'])
    expect(save()).toBeDisabled()
    await press('Owl, 1 / 3')
    expect(caption().props.value).toBe('Owl')
    await type('Caption', 'Barn owl')
    await fireEvent(caption(), 'submitEditing')
    expect(caption().props.value).toBe('Fox')
    await waitFor(() => expect(readerTold()).toContain('Sticker, 2 / 3'))
    await fireEvent(caption(), 'submitEditing')
    expect(caption().props.value).toBe('')
    await type('Caption', 'Oak')
    // After the last one there is none.
    await fireEvent(caption(), 'submitEditing')
    expect(sheet()).toBe(false)
    expect(stickers()).toEqual(['Barn owl, 1 / 3', 'Fox, 2 / 3', 'Oak, 3 / 3'])
    await pressSave()
    await waitFor(() =>
      expect(server.sent(CHANGE)).toEqual({
        name: 'Forest',
        visibility: 'friends',
        stickers: [
          { id: 'owl', caption: 'Barn owl' },
          { id: 'fox', caption: 'Fox' },
          { id: 'oak', caption: 'Oak' },
        ],
      }),
    )
  })

  test('stand close together while none has a caption', async () => {
    await openForest({}, forest({ stickers: [stickerIn('owl'), stickerIn('fox')] }))
    const tile = (at: number) => button(`Sticker, ${at} / 2`)!
    expect(tile(1).children).toHaveLength(1)
    await press('Sticker, 2 / 2')
    await type('Caption', 'Fox')
    await press('Done')
    // Then the line is there for all: they are of the same height.
    expect(tile(1).children).toHaveLength(2)
  })

  test('are put into another order by dragging', async () => {
    phone.window({ width: 402, fontScale: 1 })
    const { server } = await openForest()
    expect(text(`${kinds} Hold a sticker and drag it to change the order. The first one is the cover.`)).toBeOnTheScreen()
    const finger = await sorter(page(), { width: 370, height: 110 })
    await finger.move([20, 20], [220, 20])
    expect(stickers()).toEqual(['Fox, 1 / 3', 'Sticker, 2 / 3', 'Owl, 3 / 3'])
    await pressSave()
    await waitFor(() => expect(server.sent(CHANGE)).toMatchObject({ stickers: [{ id: 'fox' }, { id: 'oak' }, { id: 'owl' }] }))
  })

  test('stand two in a row where the text is at its largest', async () => {
    phone.window({ width: 402, fontScale: 3.1 })
    await openForest()
    const finger = await sorter(page(), { width: 370, height: 250 })
    await finger.move([20, 20], [200, 20])
    expect(stickers()).toEqual(['Fox, 1 / 3', 'Owl, 2 / 3', 'Sticker, 3 / 3'])
  })

  test('are put into another order in the sheet, too', async () => {
    await openForest()
    await press('Owl, 1 / 3')
    expect(button('Move earlier')).toBeDisabled()
    await press('Move later')
    expect(text('2 / 3')).toBeOnTheScreen()
    await press('Move later')
    expect(button('Move later')).toBeDisabled()
    await press('Done')
    expect(stickers()).toEqual(['Fox, 1 / 3', 'Sticker, 2 / 3', 'Owl, 3 / 3'])
  })

  test('are taken out: a screen reader goes on from the next one', async () => {
    await openForest()
    await press('Fox, 2 / 3')
    await press('Remove sticker')
    expect(sheet()).toBe(false)
    expect(stickers()).toEqual(['Owl, 1 / 2', 'Sticker, 2 / 2'])
    await readerAt('Sticker, 2 / 2')
    // After the last one it goes on from the one before.
    await press('Sticker, 2 / 2')
    await press('Remove sticker')
    await readerAt('Owl, 1 / 1')
    await press('Owl, 1 / 1')
    // There is no other place for it.
    expect(text('Place in the pack')).toBeNull()
    await press('Remove sticker')
    await readerAt('Add')
    // A pack of none is none.
    expect(save()).toBeDisabled()
  })
})

describe('a pack there is', () => {
  test('can be saved once something in it has changed', async () => {
    const { server, app } = await openForest()
    expect(header().title).toBe('Edit pack')
    expect(button('Who can open this pack?, Friends')).toBeOnTheScreen()
    await type('Pack name', 'Woods')
    expect(save()).toBeEnabled()
    server.answers[CHANGE] = refuse(409, 'PACK_CHANGED', 'Someone else has changed it.')
    await pressSave()
    await waitFor(() => expect(text('Someone else has changed it.')).toBeOnTheScreen())
    expect(page().queryByTestId('not added')).toBeNull()
    expect(app.path()).toMatch(/^\/stickers\/forest\/edit\b/)
    server.answers[CHANGE] = null
    await pressSave()
    await waitFor(() => expect(app.path()).toBe('/me/stickers'))
  })

  test('of a group stays for its members', async () => {
    const { server } = await openForest({}, forest({ owner: 'choir', visibility: 'members', mine: false }))
    expect(text('Only group members can use these stickers.')).toBeOnTheScreen()
    await type('Pack name', 'Woods')
    await pressSave()
    await waitFor(() => expect(server.sent(CHANGE)).toMatchObject({ name: 'Woods' }))
    expect(server.sent(CHANGE)).not.toHaveProperty('visibility')
  })

  test('is deleted once one is sure, and one is back where one came from', async () => {
    const { server, app } = await openForest({ answers: { [DELETE]: offline } })
    await type('Pack name', 'Woods')
    await press('Delete pack')
    expect(phone.question()).toEqual({ title: 'Delete the pack “Forest”?', body: 'Sent stickers will remain visible.' })
    await phone.answer('Cancel')
    expect(server.requests()).not.toContain(DELETE)
    await press('Delete pack')
    await phone.answer('Delete')
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers[DELETE] = null
    await press('Delete pack')
    await phone.answer('Delete')
    await waitFor(() => expect(app.path()).toBe('/me/stickers'))
    expect(phone.question()).toBeUndefined()
  })

  test('a new one can’t be deleted', async () => {
    await openNew()
    expect(button('Delete pack')).toBeNull()
  })

  test.each([
    ['someone else’s', forest({ mine: false, canEdit: false })],
    ['gone', refuse(404, 'PACK_NOT_FOUND')],
  ])('isn’t there to change: %s', async (_why, pack) => {
    await openForest({ answers: { [FOREST]: pack } })
    await waitFor(() => expect(text('This pack is unavailable.')).toBeOnTheScreen())
    expect(header().queryByRole('button', { name: 'Save' })).toBeNull()
  })

  test.each([
    ['the pack', FOREST, forest()],
    ['how many stickers it may hold', MINE, packsOf([], 0)],
  ] as const)('can’t be loaded, and is asked for again: %s', async (_what, asked, answer) => {
    const { server } = await openForest({ answers: { [asked]: offline } })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers[asked] = answer
    await press('Try again')
    await waitFor(() => expect(stickers()).toHaveLength(3))
  })
})

test('the form speaks Ukrainian, too', async () => {
  await openForest({ language: 'uk' })
  expect(header().title).toBe('Змінити пак')
  expect(button('Хто може відкрити пак?, Друзі')).toBeOnTheScreen()
  expect(stickers()).toEqual(['Owl, 1 / 3', 'Fox, 2 / 3', 'Наліпка, 3 / 3'])
  await press('Owl, 1 / 3')
  expect(text('Місце в паку')).toBeOnTheScreen()
  expect(button('Прибрати наліпку')).toBeOnTheScreen()
})
