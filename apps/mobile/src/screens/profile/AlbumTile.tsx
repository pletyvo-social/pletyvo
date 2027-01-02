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
  /** With three pictures where there are as many, on a card of its own: on the page of all photos. */
  mosaic?: boolean
}

/** An album among others: its cover, name and count, as one link. */
export function AlbumTile({ to, title, detail, previews, mosaic = false }: Props) {
  const styles = useStyles()
  const [cover, ...others] = previews
  const picture = (image: Media) => (
    <Image testID="picture" source={{ uri: image.smallUrl }} contentFit="cover" recyclingKey={image.id} style={styles.whole} />
  )
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${title}, ${detail}`}
      onPress={() => open(to)}
      style={({ pressed }) => [styles.tile, mosaic && styles.card, pressed && pressedStyle]}
    >
      <View style={[styles.picture, mosaic && styles.edgeToEdge]}>
        {!cover ? (
          <Icon name="image" size={28} color="text-muted" />
        ) : mosaic && others.length >= 2 ? (
          <View style={styles.three}>
            <View style={styles.large}>{picture(cover)}</View>
            <View style={styles.small}>
              {others.slice(0, 2).map((image) => (
                <View key={image.id} style={styles.half}>
                  {picture(image)}
                </View>
              ))}
            </View>
          </View>
        ) : (
          picture(cover)
        )}
      </View>
      <View style={mosaic && styles.words}>
        <Text weight="bold" numberOfLines={2}>
          {title}
        </Text>
        <Text size="small" tone="muted">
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
  card: {
    flexGrow: 1,
    gap: 0,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    backgroundColor: color.surface,
  },
  edgeToEdge: { borderRadius: 0, backgroundColor: color.active },
  words: { gap: 2, paddingVertical: space[3], paddingHorizontal: 14 },
  three: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', gap: 2 },
  large: { flex: 2 },
  small: { flex: 1, gap: 2 },
  half: { flex: 1 },
}))
