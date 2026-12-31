import { formatDuration } from '@pletyvo/core/time'
import type { Image as Media } from '@pletyvo/types'
import { Image } from 'expo-image'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { StyleSheet, View } from 'react-native'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { LiveText, Text } from '../../ui/Text'
import { PlayButton } from './PlayButton'
import { VideoPlayer } from './VideoPlayer'

type Props = {
  media: Media
  /** Which of the post's videos it is, of how many. */
  n: number
  count: number
}

/** A video of a post: its picture with a button that plays it in place. Nothing of the video itself is asked for before that. */
export function VideoTile({ media, n, count }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const [shown, setShown] = useState<'poster' | 'video' | 'failed'>('poster')
  if (!media.video) return null

  const name = t('post.playVideo', { n, count })
  const about = media.altText ?? undefined
  return (
    <>
      <View style={[styles.box, { aspectRatio: media.width / media.height }]}>
        {/* It stays under the video, which is see-through until it has come. */}
        <Image testID="video picture" source={{ uri: media.url }} contentFit="contain" style={StyleSheet.absoluteFill} />
        {shown === 'video' ? (
          <VideoPlayer address={media.video.url} picture={media.url} name={name} about={about} onFail={() => setShown('failed')} />
        ) : (
          <PlayButton name={name} about={about} onPress={() => setShown('video')}>
            <View style={styles.duration}>
              <Text size="tiny" weight="strong" style={styles.time}>
                {formatDuration(media.video.duration)}
              </Text>
            </View>
          </PlayButton>
        )}
      </View>
      {shown === 'failed' && (
        <LiveText size="small" weight="strong" tone="like">
          {t('app.errors.network')}
        </LiveText>
      )}
    </>
  )
}

const useStyles = themed(() => ({
  // Black and white on the picture itself, whatever the scheme.
  box: { minWidth: '100%', maxHeight: 480, overflow: 'hidden', borderRadius: radius.sm, borderCurve: 'continuous', backgroundColor: '#000' },
  duration: {
    position: 'absolute',
    right: space[2],
    bottom: space[2],
    paddingVertical: 1,
    paddingHorizontal: 6,
    borderRadius: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
  },
  time: { color: '#fff', fontVariant: ['tabular-nums'] },
}))
