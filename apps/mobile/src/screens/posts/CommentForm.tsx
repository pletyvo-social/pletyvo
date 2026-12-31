import { useCommentForm } from '@pletyvo/core/drafts/commentForm'
import { useCommentIdentities } from '@pletyvo/core/groupIdentities'
import { asOf, type Identity } from '@pletyvo/core/personas'
import { actorName, signedName } from '@pletyvo/core/views'
import type { Comment, Post } from '@pletyvo/types'
import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { useStore } from 'zustand'
import { useStacked } from '../../theme/growth'
import { radius, space, TOUCH } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { ActorAvatar, OwnAvatar } from '../../ui/ActorAvatar'
import { Button, type Edge, IconButton, pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { useInView } from '../../ui/PageScroll'
import { tellReader } from '../../ui/reader'
import { LiveText, Text } from '../../ui/Text'
import { useAttach } from '../../ui/useAttach'
import { usePicker } from '../../ui/usePicker'
import { WriteField, type Writing } from '../../ui/WriteField'
import { DraftPreviews } from './DraftPreviews'
import { commentFormOf } from './forms'

export type Answering = {
  /** Someone is to be answered: the cursor goes to the field, and the form comes into view. */
  begin: () => void
  /** As the field has it. */
  leadReader: Writing['leadReader']
}

type Props = {
  post: Post
  /** Someone has opened the comments to say something: the cursor is in the field at once. */
  autoFocus: boolean
  onPosted: (comment: Comment) => void
  ref?: Ref<Answering>
}

/** Where one says something under a post: a line until someone begins. */
export function CommentForm({ post, autoFocus, onPosted, ref }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  // On a group's page: the user, their personas there, the group for a moderator.
  const ids = useCommentIdentities(post.wall.id)
  const as = ids?.chosen
  const form = commentFormOf(post.id)
  const to = useStore(form.answering, (now) => now.to)
  const answer = (comment: Comment | null) => form.answering.setState({ to: comment })
  const { text, write, files, busy, error, problem, left, counting, canSend, send } = useCommentForm(form)
  const [opened, setOpened] = useState(form.begun)
  const begun = opened || form.begun() || to !== null
  const pictures = !post.wordsOnly
  // Then the field needs the whole width.
  const stacked = useStacked()

  /** At rest the photo and emoji buttons end the line of the field; else they begin the one under it. */
  const edge: Edge = begun || stacked ? 'start' : 'end'

  const field = useRef<Writing>(null)
  const { inView, follow, show } = useInView(files.images.length)
  const { attach, waiting, menu } = useAttach({ label: t('comments.addImage'), max: files.room, videos: false, onFiles: files.add })
  const picker = usePicker({
    field,
    onSticker: pictures ? (sticker) => void say(sticker.id) : undefined,
    warn: as !== undefined && as.kind !== 'me',
    disabled: busy || files.reading,
    edge: edge === 'end' || !pictures ? edge : undefined,
  })

  useImperativeHandle(ref, () => ({
    begin() {
      field.current?.focus()
      if (KeyboardController.isVisible()) show()
    },
    leadReader: (said) => field.current?.leadReader(said),
  }))

  function next() {
    if (!ids) return
    const at = ids.identities.findIndex(({ key }) => key === ids.chosen.key)
    ids.choose(ids.identities[(at + 1) % ids.identities.length].key)
  }

  async function say(stickerId?: string) {
    const comment = await send({ stickerId, as: as && asOf(as), replyTo: to?.id })
    if (!comment) return
    tellReader(t('phone.commented'))
    answer(null)
    // It moves down under the new one, out of view for a moment: there a screen reader loses it.
    follow(() => field.current?.leadReader())
    onPosted(comment)
  }

  const whose = as ? <AsSwitch identity={as} onNext={next} disabled={busy} /> : !stacked && <OwnPicture />
  const tools = (
    <View style={styles.tools}>
      {pictures && (
        <IconButton
          icon="image"
          edge={edge === 'start' ? edge : undefined}
          color="text-muted"
          label={t('comments.addImage')}
          disabled={busy || waiting || files.full}
          onPress={attach}
        />
      )}
      {picker.button}
    </View>
  )
  return (
    <View {...inView} testID="comment form" style={styles.form}>
      {to && (
        <View style={styles.answering}>
          <Text size="small" tone="muted" style={styles.whom}>
            {t('comments.reply.answering', { name: signedName(to.author) })}
          </Text>
          <Button
            variant="quiet"
            size="sm"
            flush
            disabled={busy}
            onPress={() => {
              answer(null)
              field.current?.leadReader()
            }}
          >
            {t('comments.reply.cancel')}
          </Button>
        </View>
      )}
      <View testID="line" style={styles.line}>
        {!stacked && whose}
        <View style={styles.field}>
          <WriteField
            ref={field}
            label={t('comments.label')}
            placeholder={t('comments.placeholder')}
            value={text}
            onChangeText={write}
            invalid={left < 0 || error !== ''}
            locked={busy}
            autoFocus={autoFocus}
            onFocus={() => {
              setOpened(true)
              picker.close()
            }}
          />
        </View>
        {edge === 'end' && tools}
      </View>
      <DraftPreviews files={files} field={field} />
      {waiting && (
        <View style={styles.waiting}>
          <ActivityIndicator size="small" color={colors['text-muted']} />
          <Text size="small" tone="muted">
            {t('phone.pick.preparing')}
          </Text>
        </View>
      )}
      {[problem, error].map(
        (why) =>
          why !== '' && (
            <LiveText key={why} size="small" weight="strong" tone="like" selectable>
              {why}
            </LiveText>
          ),
      )}
      {edge === 'start' && (
        <View style={styles.bar}>
          {stacked && whose}
          {tools}
          <View style={styles.count}>
            {counting && (
              <Text size="tiny" weight={left < 0 ? 'strong' : 'regular'} tone={left < 0 ? 'like' : 'muted'} style={styles.counter}>
                {left < 0 ? t('comments.over', { count: -left }) : t('comments.left', { count: left })}
              </Text>
            )}
          </View>
          {begun && <SendButton label={t('comments.send')} busy={busy} disabled={!canSend} onPress={() => void say()} />}
        </View>
      )}
      {picker.dock}
      {menu}
    </View>
  )
}

/** In the middle of the field's first line. */
const OwnPicture = () => (
  <View style={{ height: TOUCH, justifyContent: 'center' }}>
    <OwnAvatar size={32} />
  </View>
)

/** The picture of whom the comment goes out as: a tap moves on to the next one. */
function AsSwitch({ identity, disabled, onNext }: { identity: Identity; disabled: boolean; onNext: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('comments.commentAs', { name: actorName(identity.actor) })}
      disabled={disabled}
      onPress={onNext}
      style={({ pressed }) => [styles.as, pressed && pressedStyle]}
    >
      <ActorAvatar actor={identity.actor} size={28} />
      <Icon name="chevronDown" size={12} color="text-muted" />
    </Pressable>
  )
}

function SendButton({ label, busy, disabled, onPress }: { label: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  const styles = useStyles()
  const { colors } = useTheme().theme
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.send, disabled && !busy && styles.notYet, pressed && pressedStyle]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={colors['on-primary']} />
      ) : (
        <Icon name="send" size={20} color={disabled ? 'text-muted' : 'on-primary'} />
      )}
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  form: { gap: space[2] },
  answering: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[2] },
  whom: { flexShrink: 1 },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  field: { flex: 1 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  tools: { flexDirection: 'row' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  count: { flex: 1, alignItems: 'flex-end', paddingHorizontal: space[1] },
  counter: { fontVariant: ['tabular-nums'] },
  as: { flexDirection: 'row', alignItems: 'center', gap: 2, minWidth: TOUCH, minHeight: TOUCH },
  send: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color.primary,
  },
  notYet: { backgroundColor: color.active },
}))
