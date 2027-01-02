import { useLocalSearchParams } from 'expo-router'
import { PostPhotosScreen } from '../../../../../../screens/profile/PostPhotosScreen'

export default function Page() {
  const { username } = useLocalSearchParams<{ username: string }>()
  return <PostPhotosScreen key={username} username={username} />
}
