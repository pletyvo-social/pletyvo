import { act, fireEvent, screen, userEvent, within } from '@testing-library/react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { PostText } from './PostText'

const link = (words: string, address = words) => `<a href="${address}" rel="nofollow noopener noreferrer">${words}</a>`
const linkOf = (words: string) => screen.getByRole('link', { name: words })
const follow = (words: string) => userEvent.press(linkOf(words))
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms))
const sheet = () => screen.queryByTestId('open sheet')

async function hold(words: string) {
  await fireEvent(linkOf(words), 'pressIn')
  await pass(400)
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => {
  jest.useRealTimers()
  phone.reset()
})

test('shows the words in their paragraphs and lines', async () => {
  await show(<PostText content="<p>One<br>two &amp; three</p><p>Four</p>" />)
  expect(screen.getAllByTestId('paragraph').map((each) => each.children.join(''))).toEqual(['One\ntwo & three', 'Four'])
})

test('is nothing without words', async () => {
  await show(<PostText content="<p></p>" />)
  expect(screen.queryByTestId('paragraph')).toBeNull()
})

test('opens a link in the browser', async () => {
  await show(<PostText content={`<p>See ${link('https://example.org/a')}!</p>`} />)
  await follow('https://example.org/a')
  expect(phone.opened()).toEqual(['https://example.org/a'])
  expect(sheet()).toBeNull()
})

test('shows where a link really leads when its words say another place, and asks first', async () => {
  await show(<PostText content={`<p>${link('https://bank.example/in', 'https://evil.example/in')}</p>`} />)
  await follow('https://bank.example/in')
  expect(phone.opened()).toEqual([])
  expect(screen.getByRole('header', { name: 'Open this link?' })).toBeOnTheScreen()
  expect(screen.getByText('evil.example')).toBeOnTheScreen()
  expect(screen.getByText('https://evil.example/in')).toBeOnTheScreen()

  await userEvent.press(screen.getByRole('button', { name: 'Open' }))
  expect(sheet()).toBeNull()
  expect(phone.opened()).toEqual(['https://evil.example/in'])
})

test('shows the address of a link that is held, and opens nothing when it is closed', async () => {
  await show(<PostText content={`<p>${link('https://example.org/a')}</p>`} />)
  await hold('https://example.org/a')
  expect(screen.getByText('example.org')).toBeOnTheScreen()
  await act(async () => phone.back())
  expect(sheet()).toBeNull()
  expect(phone.opened()).toEqual([])
})

test('shows the address of a link in its own letters, and opens and copies what a browser takes', async () => {
  await show(<PostText content={`<p>${link('https://кордон.укр/карта')}</p>`} />)
  await hold('https://кордон.укр/карта')
  expect(screen.getByText('кордон.укр')).toBeOnTheScreen()
  expect(within(sheet()!).getByText('https://кордон.укр/карта')).toBeOnTheScreen()
  await userEvent.press(screen.getByRole('button', { name: 'Copy address' }))
  expect(phone.copied()).toBe('https://xn--d1alkcbk.xn--j1amh/%D0%BA%D0%B0%D1%80%D1%82%D0%B0')
  await userEvent.press(screen.getByRole('button', { name: 'Open' }))
  expect(phone.opened()).toEqual(['https://xn--d1alkcbk.xn--j1amh/%D0%BA%D0%B0%D1%80%D1%82%D0%B0'])
})

test('offers to be copied, but not while a link in it shows its address', async () => {
  await show(<PostText content={`<p>See ${link('https://example.org/a')}!</p>`} />)
  const offers = () => screen.getByTestId('paragraph').props.selectable
  expect(offers()).toBe(true)
  await fireEvent(linkOf('https://example.org/a'), 'pressIn')
  await pass(300)
  // React Native makes the paragraph anew when this changes, and what the finger does is lost with the old one.
  expect(offers()).toBe(true)
  expect(sheet()).toBeNull()

  // The phone makes its own offer after 400 ms at the soonest.
  await pass(80)
  expect(sheet()).not.toBeNull()
  expect(offers()).toBe(false)
  await act(async () => phone.back())
  expect(offers()).toBe(true)
})

test('shows no address to a finger that went on to scroll', async () => {
  await show(<PostText content={`<p>See ${link('https://example.org/a')}!</p>`} />)
  await fireEvent(linkOf('https://example.org/a'), 'pressIn')
  await pass(200)
  await fireEvent(linkOf('https://example.org/a'), 'pressOut')
  await pass(1000)
  expect(sheet()).toBeNull()
})

test('opens nothing by itself when the finger that held a link lifts', async () => {
  await show(<PostText content={`<p>See ${link('https://example.org/a')}!</p>`} lines={4} />)
  await hold('https://example.org/a')
  await fireEvent(linkOf('https://example.org/a'), 'pressOut')
  await fireEvent(linkOf('https://example.org/a'), 'press')
  expect(phone.opened()).toEqual([])
  await act(async () => phone.back())
  await follow('https://example.org/a')
  expect(phone.opened()).toEqual(['https://example.org/a'])
})

test('copies the address of a link, and says so', async () => {
  await show(<PostText content={`<p>${link('https://example.org/a')}</p>`} />)
  await hold('https://example.org/a')
  await userEvent.press(screen.getByRole('button', { name: 'Copy address' }))
  expect(phone.copied()).toBe('https://example.org/a')
  expect(screen.getByText('Address copied.')).toBeOnTheScreen()
})

test('says when the address could not be copied', async () => {
  phone.breaks('clipboard')
  await show(<PostText content={`<p>${link('https://example.org/a')}</p>`} />)
  await hold('https://example.org/a')
  await userEvent.press(screen.getByRole('button', { name: 'Copy address' }))
  expect(screen.getByText("Couldn't copy the address.")).toBeOnTheScreen()
})

test('shows only the first lines where there is no room for all of it', async () => {
  await show(<PostText content="<p>One</p><p>Two</p>" lines={4} />)
  expect(screen.getByTestId('paragraph').children.join('')).toBe('One\nTwo')
  expect(screen.getByTestId('paragraph')).toHaveProp('numberOfLines', 4)
})
