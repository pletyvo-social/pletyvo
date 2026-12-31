import { useMyProfile } from '@pletyvo/core/myProfile'
import { postPlainText } from '@pletyvo/core/postText'
import { serverOf, signedName } from '@pletyvo/core/views'
import type { SharedPost } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { open, openLink } from '../../shell/open'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { VerifiedMark } from '../../ui/AuthorMarks'
import { pressedStyle } from '../../ui/Button'
import { PostText } from '../../ui/PostText'
import { Text } from '../../ui/Text'
import { useFormatAgo, useTimeAgo } from '../../ui/timeAgo'
import { Gallery } from './Gallery'
import { SentSticker } from './SentSticker'

type Props = {
  /** Null once it is deleted, or hidden from the viewer. */
  post: SharedPost | null
  /** In the form that shares it: it opens nothing, and shows its first lines. */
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
      <PostText content={post.content} lines={preview ? 4 : undefined} />
      {post.sticker && <SentSticker item={post.sticker} size={preview ? 80 : 120} />}
      {post.media.length > 0 && (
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
      )}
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
          · {time}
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

const useStyles = themed((color) => ({
  frame: { gap: space[2], padding: space[3], borderWidth: 1, borderColor: color.border, borderRadius: radius.sm, borderCurve: 'continuous' },
  gone: { borderStyle: 'dashed', backgroundColor: color['surface-muted'] },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  names: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[1] },
  name: { flexShrink: 1 },
}))
