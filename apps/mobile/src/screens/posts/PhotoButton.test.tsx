import { fireEvent, screen } from '@testing-library/react-native'
import { olena, pictureOf } from '../../test/posts'
import { show } from '../../test/show'
import { Text } from '../../ui/Text'
import { PhotoButton } from './PhotoButton'
import { viewPhotos } from './viewing'

jest.mock('./viewing', () => ({ viewPhotos: jest.fn() }))

const about = { name: 'Olena', avatar: { actor: olena } }

test('opens the picture on the whole screen', async () => {
  const image = pictureOf('m1')
  await show(
    <PhotoButton image={image} label="Open the avatar" about={about}>
      <Text>O</Text>
    </PhotoButton>,
  )
  await fireEvent.press(screen.getByRole('button', { name: 'Open the avatar' }), { currentTarget: { id: 'the avatar' } })
  const opener = expect.objectContaining({ id: 'the avatar' })
  expect(viewPhotos).toHaveBeenCalledWith({ photos: [image], index: 0, about, opener })
})

test('is nothing to press where there is no picture', async () => {
  await show(
    <PhotoButton image={null} label="Open the avatar" about={about}>
      <Text>O</Text>
    </PhotoButton>,
  )
  expect(screen.getByText('O')).toBeOnTheScreen()
  expect(screen.queryByRole('button')).toBeNull()
})
