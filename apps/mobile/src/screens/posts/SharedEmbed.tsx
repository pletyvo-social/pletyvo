import { useMyProfile } from '@pletyvo/core/myProfile'
import { postPlainText } from '@pletyvo/core/postText'
import { serverOf, signedName } from '@pletyvo/core/views'
import type { Image as Media, SharedPost } from '@pletyvo/types'
import { Image } from 'expo-image'
import { useTranslation } from 'react-i18next'
import { Pressable, StyleSheet, View } from 'react-native'
import { open, openLink } from '../../shell/open'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { VerifiedMark } from '../../ui/AuthorMarks'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { PostText } from '../../ui/PostText'
import { Text } from '../../ui/Text'
import { useFormatAgo, useTimeAgo } from '../../ui/timeAgo'
import { Gallery } from './Gallery'
import { SentSticker } from './SentSticker'

type Props = {
  /** Null once it is deleted, or hidden from the viewer. */
  post: SharedPost | null
  /** In the form that shares it: it opens nothing, and takes little room. */
  preview?: boolean
}

/** The post that another one shares, in a frame. It opens on its own page, or on its server's. */
export function SharedEmbed({ post, preview = false }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const formatAgo = useFormatAgo()
  const { profile } = useMyProfile()
  if (!post) {
    return (
      <View style={[styles.frame, styles.gone]}>
        <Text tone="muted">{t('share.unavailable')}</Text>
      </View>
    )
  }

  const { author } = post
  const here = serverOf(author.handle) === serverOf(profile.handle)
  const openIt = () => (here ? open(`/p/${post.id}`) : openLink(post.url))

  return (
    // Opens it wherever it is touched. For screen readers, its head does.
    <Pressable
      accessible={false}
      focusable={false}
      importantForAccessibility="no"
      disabled={preview}
      onPress={openIt}
      style={({ pressed }) => [styles.frame, pressed && pressedStyle]}
    >
      <Head post={post} onPress={preview ? undefined : openIt} />
      {preview ? post.content !== '' && <Text numberOfLines={4}>{postPlainText(post.content)}</Text> : <PostText content={post.content} />}
      {post.sticker && (
        <SentSticker item={post.sticker} size={preview ? 80 : 120} mine={preview || (profile.handle === author.handle && !profile.admin)} />
      )}
      {post.media.length > 0 &&
        (preview ? (
          <Thumbs media={post.media} />
        ) : (
          <Gallery
            media={post.media}
            size="sm"
            about={() => ({
              name: signedName(author),
              detail: formatAgo(post.createdAt),
              avatar: { actor: author },
              caption: postPlainText(post.content) || undefined,
            })}
          />
        ))}
    </Pressable>
  )
}

/** Whose it is and when it was written: apart from the rest, as the time changes by itself. */
function Head({ post: { author, createdAt }, onPress }: { post: SharedPost; onPress?: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const time = useTimeAgo(createdAt)
  const words = (
    <>
      <ActorAvatar actor={author} size={28} />
      <View style={styles.names}>
        <Text weight="strong" style={styles.name}>
          {signedName(author)}
        </Text>
        <VerifiedMark actor={author} size={14} />
        <Text size="tiny" tone="muted">
          {time}
        </Text>
      </View>
    </>
  )
  if (!onPress) return <View style={styles.head}>{words}</View>
  // One link for a screen reader, which then says nothing of what is in it.
  const spoken = [signedName(author), author.verified && t('verified.label'), t('share.openEmbed', { time })]
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={spoken.filter(Boolean).join(', ')}
      onPress={onPress}
      style={({ pressed }) => [styles.head, pressed && pressedStyle]}
    >
      {words}
    </Pressable>
  )
}

/** Its photos and videos, small: enough to see which post it is. */
function Thumbs({ media }: { media: Media[] }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const videos = media.filter(({ video }) => video).length
  const photos = media.length - videos
  const words = [photos > 0 && t('pending.photos', { count: photos }), videos > 0 && t('pending.videos', { count: videos })]
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={words.filter(Boolean).join(', ')} style={styles.thumbs}>
      {media.slice(0, 4).map((item) => (
        <View key={item.id} style={styles.thumb}>
          <Image source={{ uri: item.smallUrl }} contentFit="cover" style={StyleSheet.absoluteFill} />
          {item.video && (
            <View style={styles.play}>
              <Icon name="play" size={14} ink="#fff" filled />
            </View>
          )}
        </View>
      ))}
      {media.length > 4 && (
        <Text size="small" weight="medium" tone="muted">
          +{media.length - 4}
        </Text>
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  frame: { gap: space[2], padding: space[3], borderWidth: 1, borderColor: color.border, borderRadius: radius.sm, borderCurve: 'continuous' },
  gone: { borderStyle: 'dashed', backgroundColor: color['surface-muted'] },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  names: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[2] },
  name: { flexShrink: 1 },
  thumbs: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  thumb: {
    flex: 1,
    maxWidth: 64,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color['surface-muted'],
  },
  // Black and white on the picture itself, whatever the scheme.
  play: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: 'rgba(0, 0, 0, 0.6)' },
}))
