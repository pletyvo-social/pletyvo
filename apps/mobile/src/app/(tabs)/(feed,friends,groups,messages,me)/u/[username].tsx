import { useLocalSearchParams } from 'expo-router'
import { ProfileScreen } from '../../../../screens/profile/ProfileScreen'

export default function Page() {
  const { username } = useLocalSearchParams<{ username: string }>()
  return <ProfileScreen key={username} username={username} />
}
