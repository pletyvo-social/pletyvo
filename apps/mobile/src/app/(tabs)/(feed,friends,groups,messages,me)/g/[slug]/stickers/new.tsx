import { useLocalSearchParams } from 'expo-router'
import { StickerEditor } from '../../../../../../screens/profile/StickerEditor'

export default function Page() {
  const { slug } = useLocalSearchParams<{ slug: string }>()
  return <StickerEditor key={slug} group={slug} />
}
