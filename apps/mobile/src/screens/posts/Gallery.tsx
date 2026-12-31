import type { Image as Media } from '@pletyvo/types'
import { Image } from 'expo-image'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Text } from '../../ui/Text'
import { VideoTile } from './VideoTile'
import { type PhotoAbout, viewPhotos } from './viewing'

type Props = {
  media: Media[]
  about: () => PhotoAbout
  /** `sm` for a shared post or a comment: not as tall. */
  size?: 'md' | 'sm'
}

/**
 * Up to four pictures in a grid; the last one says how many more there are.
 * A picture opens in the viewer, which goes through all of them. Videos go
 * above the pictures, each as wide as the post, and play in place.
 */
export function Gallery({ media, about, size = 'md' }: Props) {
  const videos = media.filter((item) => item.video)
  const pictures = media.filter((item) => !item.video)
  return (
    <>
      {videos.map((video, index) => (
        <VideoTile key={video.id} media={video} n={index + 1} count={videos.length} />
      ))}
      {pictures.length > 0 && <Pictures media={pictures} about={about} size={size} />}
    </>
  )
}

function Pictures({ media, about, size }: Required<Props>) {
  const { t } = useTranslation()
  const styles = useStyles()
  const count = Math.min(media.length, 4)
  const more = media.length - count

  const tile = (at: number): ReactNode => {
    const image = media[at]
    return (
      <Pressable
        key={image.id}
        accessibilityRole="button"
        accessibilityLabel={image.altText ?? t('post.openImage', { n: at + 1, count: media.length })}
        onPress={({ currentTarget }) => viewPhotos({ photos: media, index: at, about: about(), opener: currentTarget })}
        style={({ pressed }) => [styles.tile, pressed && pressedStyle]}
      >
        <Image
          testID="picture"
          source={{ uri: image.smallUrl }}
          placeholder={image.blurhash ? { blurhash: image.blurhash } : undefined}
          contentFit="cover"
          style={StyleSheet.absoluteFill}
        />
        {image.altText && (
          <View style={styles.alt} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text allowFontScaling={false} weight="bold" style={styles.altWord}>
              ALT
            </Text>
          </View>
        )}
        {more > 0 && at === count - 1 && (
          <View style={styles.more} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text allowFontScaling={false} weight="bold" style={styles.moreCount}>
              +{more}
            </Text>
          </View>
        )}
      </Pressable>
    )
  }

  return (
    <View
      style={[
        styles.gallery,
        size === 'sm' && styles.low,
        { aspectRatio: count === 1 ? media[0].width / media[0].height : count === 2 ? 2 : 1.5 },
      ]}
    >
      {count === 3 ? (
        <>
          <View style={styles.wide}>{tile(0)}</View>
          <View style={styles.column}>
            {tile(1)}
            {tile(2)}
          </View>
        </>
      ) : count === 4 ? (
        <View style={styles.column}>
          <View style={styles.row}>
            {tile(0)}
            {tile(1)}
          </View>
          <View style={styles.row}>
            {tile(2)}
            {tile(3)}
          </View>
        </View>
      ) : (
        media.map((_, at) => tile(at))
      )}
    </View>
  )
}

const GAP = 4

const useStyles = themed((color) => ({
  gallery: {
    // A tall picture is cut at its height, not made narrower.
    minWidth: '100%',
    maxHeight: 480,
    flexDirection: 'row',
    gap: GAP,
    overflow: 'hidden',
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.active,
  },
  low: { maxHeight: 280 },
  tile: { flex: 1, overflow: 'hidden' },
  wide: { flex: 2 },
  column: { flex: 1, gap: GAP },
  row: { flex: 1, flexDirection: 'row', gap: GAP },
  alt: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    paddingVertical: 1,
    paddingHorizontal: 5,
    borderRadius: space[1],
    backgroundColor: color.surface,
  },
  altWord: { fontSize: 10, lineHeight: 14 },
  more: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: `${color.shadow}73` },
  moreCount: { fontSize: 26, lineHeight: 32, color: color['on-shadow'] },
}))
