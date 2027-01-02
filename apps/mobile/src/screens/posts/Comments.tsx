import { deleteComment } from '@pletyvo/core/comments'
import { useCommentsWaiting } from '@pletyvo/core/groupIdentities'
import { useMyProfile } from '@pletyvo/core/myProfile'
import type { CommentList } from '@pletyvo/core/useComments'
import { actorPath } from '@pletyvo/core/views'
import type { Comment, Post } from '@pletyvo/types'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, View, type ViewInstance } from 'react-native'
import { open } from '../../shell/open'
import { space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { ask } from '../../ui/ask'
import { Button } from '../../ui/Button'
import { useKept } from '../../ui/kept'
import { useReveal } from '../../ui/PageScroll'
import { LiveText, Text } from '../../ui/Text'
import { useLead } from '../../ui/useLead'
import { type Answering, CommentForm } from './CommentForm'
import { CommentItem } from './CommentItem'
import { commentFormOf } from './forms'

type Props = {
  post: Post
  /** What was read of them; undefined for the moment until they are asked for. */
  list?: CommentList
  /** How many comments the post has now, as the card shows it. */
  count: number
  /** The viewer added (1) or deleted (-1) one. */
  onCountChange: (by: number) => void
  /** Someone has just opened them: where there are none yet, to write the first one. */
  asked: boolean
}

/** The parts of a comment that others lead to. */
type Place = { all?: ViewInstance | null; start?: ViewInstance | null }

/**
 * A post's comments: a flat list, oldest to newest, the latest few first, and
 * the form for a new one where the viewer may comment.
 */
export function Comments({ post, list, count, onCountChange, asked }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const { profile: mine } = useMyProfile()
  const reveal = useReveal()
  const lead = useLead()
  const waiting = useCommentsWaiting(post.wall.id)
  /** The comment that could not be deleted. It says so itself: the end of a long list would be out of view. */
  const [notDeleted, setNotDeleted] = useKept<string | null>('comment not deleted', null)
  const { status = 'loading', items = [], earlier = 'idle' } = list ?? {}
  const mayComment = post.permissions.comment && !waiting

  const form = useRef<Answering>(null)
  const places = useRef(new Map<string, Place>())
  const [marked, setMarked] = useState<string | null>(null)
  useEffect(() => {
    if (!marked) return
    const timer = setTimeout(() => setMarked(null), 1500)
    return () => clearTimeout(timer)
  }, [marked])

  const place = (id: string, part: keyof Place) => (it: ViewInstance | null) => {
    places.current.set(id, { ...places.current.get(id), [part]: it })
  }
  function leadTo(id: string) {
    const { all } = places.current.get(id) ?? {}
    if (all) reveal(all, 'middle')
    lead(() => places.current.get(id)?.start)
    setMarked(id)
  }

  /** The button for earlier ones was pressed. It goes once all of them are here. */
  const asksEarlier = useRef(false)
  const first = items[0]?.id
  useEffect(() => {
    if (earlier === 'loading' || !asksEarlier.current) return
    asksEarlier.current = false
    if (earlier === 'done') lead(() => places.current.get(first)?.start)
  }, [earlier, first, lead])

  function loadEarlier() {
    asksEarlier.current = true
    list?.loadEarlier()
  }

  function reply(comment: Comment) {
    commentFormOf(post.id).answering.setState({ to: comment })
    form.current?.begin()
  }

  async function remove(comment: Comment) {
    const sure = await ask({
      title: t('comments.delete.title'),
      body: t('comments.delete.body'),
      confirm: t('comments.delete.confirm'),
    })
    if (!sure) return
    setNotDeleted(null)
    try {
      await deleteComment(comment)
    } catch {
      setNotDeleted(comment.id)
      return
    }
    const at = items.findIndex(({ id }) => id === comment.id)
    const next = items[at + 1] ?? items[at - 1]
    list?.remove(comment.id)
    onCountChange(-1)
    if (next) lead(() => places.current.get(next.id)?.start, t('phone.commentDeleted'))
    else form.current?.leadReader(t('phone.commentDeleted'))
    const { answering } = commentFormOf(post.id)
    if (answering.getState().to?.id === comment.id) answering.setState({ to: null })
  }

  return (
    <View style={styles.comments}>
      {status === 'loading' && (
        <View style={styles.state}>
          <ActivityIndicator size="small" color={colors['text-muted']} />
          <Text size="small" tone="muted">
            {t('comments.loading')}
          </Text>
        </View>
      )}
      {status === 'failed' && (
        <View style={styles.state}>
          <LiveText size="small" tone="muted">
            {t('comments.loadFailed')}
          </LiveText>
          <Button variant="quiet" size="sm" flush onPress={list?.retry}>
            {t('comments.retry')}
          </Button>
        </View>
      )}
      {status === 'ready' && earlier !== 'done' && (
        <Button variant="quiet" size="sm" flush busy={earlier === 'loading'} onPress={loadEarlier}>
          {earlier === 'failed' ? t('comments.earlierFailed') : t('comments.earlier', { count: Math.max(count - items.length, 1) })}
        </Button>
      )}
      {status === 'ready' && items.length === 0 && (
        <Text size="small" tone="muted">
          {t(post.permissions.comment ? 'comments.empty' : 'comments.emptyReadOnly')}
        </Text>
      )}
      {status === 'ready' &&
        items.map((comment) => {
          const answered = comment.replyTo?.id
          return (
            <CommentItem
              key={comment.id}
              ref={place(comment.id, 'all')}
              start={place(comment.id, 'start')}
              comment={comment}
              canReact={!post.wordsOnly}
              marked={marked === comment.id}
              notDeleted={notDeleted === comment.id}
              onShowAnswered={answered && items.some(({ id }) => id === answered) ? () => leadTo(answered) : undefined}
              onReply={mayComment && !post.wordsOnly ? () => reply(comment) : undefined}
              onEdited={(now) => list?.update(now)}
              onDelete={() => void remove(comment)}
            />
          )
        })}
      {mayComment && (
        <CommentForm
          ref={form}
          post={post}
          autoFocus={asked && count === 0}
          onPosted={(comment) => {
            list?.add(comment)
            onCountChange(1)
          }}
        />
      )}
      {!post.permissions.comment && !waiting && post.wall.type === 'group' && post.wall.username !== '' && (
        <View style={styles.state}>
          <Text size="small" tone="muted">
            {t('comments.membersOnly')}
          </Text>
          <Button variant="quiet" size="sm" flush onPress={() => open(actorPath(post.wall, mine.handle))}>
            {t('comments.join')}
          </Button>
        </View>
      )}
    </View>
  )
}

const useStyles = themed((color) => ({
  comments: { gap: space[3], paddingTop: space[3], paddingBottom: space[2], borderTopWidth: 1, borderColor: color.border },
  state: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space[2] },
}))
