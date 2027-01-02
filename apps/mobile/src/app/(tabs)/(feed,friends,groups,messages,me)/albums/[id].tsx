import { useLocalSearchParams } from 'expo-router'
import { AlbumScreen } from '../../../../screens/profile/AlbumScreen'

export default function Page() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <AlbumScreen key={id} id={id} />
}
