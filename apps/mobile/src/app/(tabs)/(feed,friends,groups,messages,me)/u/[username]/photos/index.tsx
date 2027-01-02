import { useLocalSearchParams } from 'expo-router'
import { PhotosScreen } from '../../../../../../screens/profile/PhotosScreen'

export default function Page() {
  const { username } = useLocalSearchParams<{ username: string }>()
  return <PhotosScreen key={username} username={username} />
}
