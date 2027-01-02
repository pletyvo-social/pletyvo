import { useLocalSearchParams } from 'expo-router'
import { StickersScreen } from '../../../../../screens/profile/StickersScreen'

export default function Page() {
  const { username } = useLocalSearchParams<{ username: string }>()
  return <StickersScreen key={username} username={username} />
}
