import type { Identity } from '@pletyvo/core/personas'
import { fireEvent, screen } from '@testing-library/react-native'
import { choir, mavka, olena } from '../../test/posts'
import { show } from '../../test/show'
import { open } from '../../shell/open'
import { PostAsPicker } from './PostAsPicker'

jest.mock('../../shell/open', () => ({ open: jest.fn() }))

const identities: Identity[] = [
  { kind: 'me', key: 'me', actor: olena },
  { kind: 'persona', key: mavka.id, actor: mavka },
  { kind: 'group', key: choir.id, actor: choir, moderatorsOnly: true },
]
const chosen = jest.fn()
beforeEach(() => chosen.mockClear())

test('shows whom one can write as, and which of them it is', async () => {
  await show(<PostAsPicker identities={identities} value={identities[1]} onChange={chosen} />)
  expect(screen.getByText('Post as:')).toBeOnTheScreen()
  expect(screen.getByRole('button', { name: 'Olena' })).not.toBeSelected()
  expect(screen.getByRole('button', { name: 'Mavka, group profile' })).toBeSelected()
  await fireEvent.press(screen.getByRole('button', { name: 'Choir, moderators only' }))
  expect(chosen).toHaveBeenCalledWith(choir.id)
})

test('changes nothing while the post is on its way', async () => {
  await show(<PostAsPicker identities={identities} value={identities[0]} onChange={chosen} disabled />)
  expect(screen.getByRole('button', { name: 'Mavka, group profile' })).toBeDisabled()
})

test('leads to where a new profile is made, if the group allows any', async () => {
  const { rerender } = await show(<PostAsPicker identities={identities} value={identities[0]} onChange={chosen} newPersona="/g/choir/personas" />)
  await fireEvent.press(screen.getByRole('link', { name: 'New group profile' }))
  expect(open).toHaveBeenCalledWith('/g/choir/personas')
  await rerender(<PostAsPicker identities={identities} value={identities[0]} onChange={chosen} />)
  expect(screen.queryByRole('link')).toBeNull()
})
