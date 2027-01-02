import { useLocalSearchParams } from 'expo-router'
import { StickerEditor } from '../../../../../screens/profile/StickerEditor'

export default function Page() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <StickerEditor key={id} id={id} />
}
