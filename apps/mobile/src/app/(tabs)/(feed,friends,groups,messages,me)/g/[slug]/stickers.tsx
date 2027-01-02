import { useLocalSearchParams } from 'expo-router'
import { StickersScreen } from '../../../../../screens/profile/StickersScreen'

export default function Page() {
  const { slug } = useLocalSearchParams<{ slug: string }>()
  return <StickersScreen key={slug} group={slug} />
}
