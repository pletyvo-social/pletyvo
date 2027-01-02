import type { Image as Media } from '@pletyvo/types'
import { Image } from 'expo-image'
import { Pressable, View } from 'react-native'
import { open } from '../../shell/open'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Text } from '../../ui/Text'

type Props = {
  to: string
  title: string
  /** "18 photos · updated 3 December". */
  detail: string
  /** The cover first; an empty album has none. */
  previews: Media[]
}

/** An album among others: its cover, name and count, as one link. */
export function AlbumTile({ to, title, detail, previews: [cover] }: Props) {
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${detail}`}
      onPress={() => open(to)}
      style={({ pressed }) => [styles.tile, pressed && pressedStyle]}
    >
      <View style={styles.picture}>
        {cover ? (
          <Image testID="picture" source={{ uri: cover.smallUrl }} contentFit="cover" recyclingKey={cover.id} style={styles.whole} />
        ) : (
          <Icon name="image" size={28} color="text-muted" />
        )}
      </View>
      <View>
        <Text weight="bold" numberOfLines={2}>
          {title}
        </Text>
        <Text size="small" tone="muted" numberOfLines={2}>
          {detail}
        </Text>
      </View>
    </Pressable>
  )
}

/** The same tile's shape while the albums load, so that nothing moves when they come. */
export function AlbumTilePlaceholder() {
  const styles = useStyles()
  return (
    <View style={styles.tile}>
      <View style={styles.picture} />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text> </Text>
        <Text size="small"> </Text>
      </View>
    </View>
  )
}

const useStyles = themed((color) => ({
  tile: { gap: space[2] },
  picture: {
    aspectRatio: 4 / 3,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color['surface-muted'],
  },
  whole: { width: '100%', height: '100%' },
}))
