import { View } from 'react-native'
import { Screen } from '../ui/Screen'

/** In place of a page that is still to come. */
export function Soon({ page }: { page: string }) {
  return (
    <Screen>
      <View testID={`page ${page}`} />
    </Screen>
  )
}
