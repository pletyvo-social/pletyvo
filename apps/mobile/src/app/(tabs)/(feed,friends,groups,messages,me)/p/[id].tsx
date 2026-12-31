import { useLocalSearchParams } from 'expo-router'
import { PostScreen } from '../../../../screens/posts/PostScreen'

export default function Page() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <PostScreen key={id} id={id} />
}
