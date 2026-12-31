import { clearSession, signedIn } from '@pletyvo/api-client/session'
import type { Pack, Sticker } from '@pletyvo/types'
import { act, fireEvent, screen } from '@testing-library/react-native'
import '../device/platform'
import { phone } from '../test/phone'
import { type Answers, later, refuse, serve, tokensFor } from '../test/server'
import { show } from '../test/show'
import { StickerGrid } from './StickerGrid'

beforeEach(() => {
  phone.reset()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const sticker = (id: string, caption: string | null): Sticker => ({
  id,
  packId: 'pack',
  url: `https://pletyvo.net.ua/${id}.webp`,
  smallUrl: `https://pletyvo.net.ua/${id}-small.webp`,
  caption,
})
const pack = (name: string, stickers: Sticker[], more: Partial<Pack> = {}): Pack => ({
  id: name,
  name,
  owner: 'olena',
  visibility: 'public',
  mine: true,
  canEdit: true,
  inCollection: false,
  available: true,
  deleted: false,
  stickers,
  ...more,
})
const cats = pack('Cats', [sticker('tom', 'Tom sleeps'), sticker('kit', null)])
const dogs = pack('Dogs', [sticker('rex', 'Rex runs')])
const packs = (...own: Pack[]) => ({ limit: 20, packs: own })

async function grid({ answers = {}, group, warn = false }: { answers?: Answers; group?: string; warn?: boolean } = {}) {
  const server = serve({ 'GET /stickers/picker': packs(cats, dogs), ...answers })
  const onPick = jest.fn()
  await show(<StickerGrid onPick={onPick} group={group} warn={warn} />)
  return { server, onPick }
}

const button = (name: string) => screen.findByRole('button', { name })
/** What is picked from, by its small picture. */
const offered = () => screen.queryAllByTestId('sticker').map((each) => each.props.accessibilityLabel as string)

test('opens on the first pack, and hands over the sticker that is tapped', async () => {
  const { onPick } = await grid()
  expect(await button('Cats')).toBeSelected()
  expect(offered()).toEqual(['Tom sleeps', 'Sticker'])
  await fireEvent.press(await button('Tom sleeps'))
  expect(onPick).toHaveBeenCalledWith(cats.stickers[0])
})

test('opens another pack, and the recent ones next time', async () => {
  await grid()
  await fireEvent.press(await button('Dogs'))
  expect(await button('Dogs')).toBeSelected()
  expect(await button('Cats')).not.toBeSelected()
  await fireEvent.press(await button('Rex runs'))
  await screen.unmount()
  await grid()
  expect(await button('Recent')).toBeSelected()
  expect(offered()).toEqual(['Rex runs'])
})

test('finds them by their words and by their pack', async () => {
  await grid()
  await fireEvent.changeText(await screen.findByLabelText('Search packs and captions'), 'runs')
  expect(offered()).toEqual(['Rex runs'])
  await fireEvent.changeText(screen.getByLabelText('Search packs and captions'), 'cats')
  expect(offered()).toEqual(['Tom sleeps', 'Sticker'])
  await fireEvent.changeText(screen.getByLabelText('Search packs and captions'), 'cow')
  expect(screen.getByText('No stickers here yet.')).toBeOnTheScreen()
})

test('waits for them, and says when there are none', async () => {
  const answer = later<object>()
  await grid({ answers: { 'GET /stickers/picker': answer.answer } })
  expect(screen.getByText('Loading…')).toBeOnTheScreen()
  await act(async () => answer.come(packs()))
  expect(await screen.findByText('No stickers here yet.')).toBeOnTheScreen()
})

test('says why they didn’t come, and tries again', async () => {
  const { server } = await grid({ answers: { 'GET /stickers/picker': refuse(500, 'INTERNAL', 'The server has a problem.') } })
  expect(await screen.findByText('The server has a problem.')).toBeOnTheScreen()
  server.answers['GET /stickers/picker'] = packs(cats)
  await fireEvent.press(await button('Try again'))
  expect(await button('Cats')).toBeSelected()
})

test('leads to one’s own packs, and says who can see that a pack is theirs', async () => {
  await grid({ warn: true })
  expect(await screen.findByText('Anyone who opens a sticker from your pack can see that you own it.')).toBeOnTheScreen()
  expect(await screen.findByRole('link', { name: 'My stickers' })).toBeOnTheScreen()
})

test('has the packs of the group whose page it is on, with the own ones in one request', async () => {
  const { server } = await grid({ group: 'choir', answers: { 'GET /stickers/picker?group=choir': packs(cats, dogs) } })
  expect(await button('Dogs')).toBeOnTheScreen()
  expect(server.requests()).toEqual(['GET /stickers/picker?group=choir'])
})

test('adds those of a group on another server once they come, and does without them', async () => {
  const their = later<object>()
  await grid({ group: 'choir@example.org', answers: { 'GET /groups/choir%40example.org/stickers': their.answer } })
  expect(await button('Dogs')).toBeOnTheScreen()
  expect(screen.queryByRole('button', { name: 'Notes' })).toBeNull()
  await act(async () => their.come(packs(pack('Notes', [sticker('do', 'Do')]))))
  expect(await button('Notes')).toBeOnTheScreen()
  await screen.unmount()

  await grid({ group: 'choir@example.org', answers: { 'GET /groups/choir%40example.org/stickers': refuse(502, 'UNREACHABLE') } })
  expect(await button('Dogs')).toBeOnTheScreen()
})
