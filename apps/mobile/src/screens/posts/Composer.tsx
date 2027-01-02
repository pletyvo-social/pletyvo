import { usePostForm } from '@pletyvo/core/drafts/postForm'
import type { PostDraft, PostPlace } from '@pletyvo/core/posts'
import type { Post } from '@pletyvo/types'
import { type ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, type PressableInstance, View } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { useStacked } from '../../theme/growth'
import { space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { Button, type Edge, IconButton } from '../../ui/Button'
import { useInView } from '../../ui/PageScroll'
import { LiveText, Text } from '../../ui/Text'
import { useAttach } from '../../ui/useAttach'
import { useLead } from '../../ui/useLead'
import { usePicker } from '../../ui/usePicker'
import { WriteField, type Writing } from '../../ui/WriteField'
import { Audience } from './Audience'
import { DraftPreviews } from './DraftPreviews'
import { postFormOf } from './forms'
import { SentSticker } from './SentSticker'

type Props = {
  /** Whose wall it is for: a username, a group's slug, or `me`. What is written stays there until it is sent. */
  wall: string
  /** What kind of wall that is: it decides the words for who will see the post. */
  place: PostPlace
  label: string
  placeholder: string
  /** Sends the post: answers with it, or null while the server still processes its photos. Once it rejects, the draft stays, with the reason under it. */
  onPublish: (draft: PostDraft) => Promise<Post | null>
  /** Before the field: the picture of whoever writes. */
  avatar?: ReactNode
  /** Above the field: whom the post goes out as. */
  top?: ReactNode
  /** More to choose, above the buttons. */
  tools?: ReactNode
  /** A line under all of it: who may delete the post, say. */
  hint?: string
  submitLabel?: string
  /** The slug of the group whose stickers are offered too. */
  group?: string
  /** Says that a sticker tells whose its pack is: when one writes as someone else than oneself. */
  warnSticker?: boolean
}

/** Where one writes a post: a line until someone begins. */
export function Composer({ wall, place, label, placeholder, onPublish, avatar, top, tools, hint, submitLabel, group, warnSticker }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const form = postFormOf(wall)
  const { text, write, files, sticker, setSticker, visibility, setVisibility, error, busy, left, counting, canSubmit, submit } = usePostForm(form)
  const [opened, setOpened] = useState(() => form.begun() || visibility !== 'public')
  const lead = useLead()
  const field = useRef<Writing>(null)
  /** Takes the sticker out again. */
  const unstick = useRef<PressableInstance>(null)
  const photos = files.images.length > 0
  const { inView } = useInView(files.images.length + (sticker ? 1 : 0))
  const { attach, waiting, menu } = useAttach({ label: t('composer.addImage'), max: files.room, videos: true, onFiles: files.add })
  const picker = usePicker({
    field,
    onSticker: photos
      ? undefined
      : (picked) => {
          setSticker(picked)
          lead(() => unstick.current)
        },
    group,
    warn: warnSticker,
    disabled: busy || files.reading,
  })
  const begun = opened || form.begun()
  // Then the field needs the whole width.
  const stacked = useStacked()

  async function publish() {
    let post: Post | null = null
    const out = await submit(async (draft) => {
      post = await onPublish(draft)
    })
    if (!out) return
    setOpened(false)
    void KeyboardController.dismiss()
    field.current?.leadReader(post ? t('phone.published') : undefined)
  }

  const photoButton = (edge: Edge) => (
    <IconButton
      icon="image"
      edge={edge}
      color="text-muted"
      label={t('composer.addImage')}
      disabled={busy || waiting || files.full || !!sticker}
      onPress={attach}
    />
  )
  return (
    <View {...inView} testID="composer" style={styles.form}>
      {begun && top}
      <View testID="line" style={styles.line}>
        {!stacked && avatar}
        <View style={styles.field}>
          <WriteField
            ref={field}
            label={label}
            placeholder={placeholder}
            value={text}
            onChangeText={write}
            invalid={left < 0}
            locked={busy}
            onFocus={() => {
              setOpened(true)
              picker.close()
            }}
          />
        </View>
        {!begun && !stacked && photoButton('end')}
      </View>
      {!begun && stacked && photoButton('start')}
      {sticker && (
        <View style={styles.sticker}>
          {warnSticker && (
            <Text size="small" tone="muted">
              {t('stickers.warning')}
            </Text>
          )}
          <SentSticker item={sticker} mine />
          <Button
            ref={unstick}
            variant="secondary"
            size="sm"
            disabled={busy}
            onPress={() => {
              setSticker(null)
              field.current?.leadReader()
            }}
          >
            {t('stickers.remove')}
          </Button>
        </View>
      )}
      <DraftPreviews files={files} field={field} />
      {waiting && (
        <View style={styles.waiting}>
          <ActivityIndicator size="small" color={colors['text-muted']} />
          <Text size="small" tone="muted">
            {t('phone.pick.preparing')}
          </Text>
        </View>
      )}
      {error !== '' && (
        <LiveText size="small" weight="strong" tone="like" selectable>
          {error}
        </LiveText>
      )}
      {begun && (
        <>
          {tools}
          <View style={styles.bar}>
            <View style={styles.tools}>
              {photoButton('start')}
              {picker.button}
            </View>
            <Audience place={place} value={visibility} onChange={setVisibility} disabled={busy} />
            {counting && (
              <Text size="tiny" weight={left < 0 ? 'strong' : 'regular'} tone={left < 0 ? 'like' : 'muted'} style={styles.counter}>
                {t('composer.left', { count: left })}
              </Text>
            )}
            <Button size="sm" busy={busy} disabled={!canSubmit} onPress={() => void publish()} style={styles.publish}>
              {busy ? t('composer.publishing') : files.uploading ? t('composer.uploading') : (submitLabel ?? t('post.publish'))}
            </Button>
          </View>
          {picker.dock}
          {(hint || visibility !== 'public') && (
            <Text size="tiny" tone="muted">
              {[visibility !== 'public' && t(`visibility.explain.${place}.${visibility}`), hint].filter(Boolean).join(' ')}
            </Text>
          )}
        </>
      )}
      {menu}
    </View>
  )
}

const useStyles = themed(() => ({
  form: { gap: space[2] },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  field: { flex: 1 },
  sticker: { alignItems: 'flex-start', gap: space[2] },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  tools: { flexDirection: 'row' },
  bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space[2] },
  counter: { fontVariant: ['tabular-nums'] },
  publish: { flexGrow: 1 },
}))
