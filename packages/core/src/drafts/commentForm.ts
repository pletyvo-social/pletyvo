import { errorText } from '@pletyvo/api-client/api'
import type { Comment } from '@pletyvo/types'
import i18n from 'i18next'
import { createStore, useStore } from 'zustand'
import { COMMENT_LIMIT, postComment } from '../comments'
import { POST_LIMITS } from '../posts'
import { type DraftDevice, draftFiles, useDraftFiles } from './draftFiles'

/** A counter shows once this few characters are left. */
const COUNTER_FROM = 200

type State = {
  text: string
  /** Why the comment couldn't go. */
  error: string
  /** Why a photo couldn't join it. */
  problem: string
  /** It is being sent. */
  busy: boolean
}

export type CommentForm = ReturnType<typeof commentForm>

/** What someone is about to say under a post. It lasts as long as the app keeps it, whether its form shows or not. */
export function commentForm(postId: string, device: DraftDevice) {
  const store = createStore<State>()(() => ({ text: '', error: '', problem: '', busy: false }))
  const files = draftFiles({ kind: 'comment', limit: POST_LIMITS.media, device, onProblem: (problem) => store.setState({ problem }) })
  return {
    postId,
    store,
    files,
    /** Whether something would be lost with it. */
    begun: () => store.getState().text.trim() !== '' || files.any(),
  }
}

export function useCommentForm({ postId, store, files: draft }: CommentForm) {
  const { text, error, problem, busy } = useStore(store)
  const files = useDraftFiles(draft, busy)
  const length = [...text.trim()].length
  const left = COMMENT_LIMIT - length
  const something = length > 0 || files.images.length > 0
  const canSend = something && left >= 0 && !busy && !files.reading

  return {
    text,
    write: (words: string) => store.setState({ text: words }),
    files,
    error,
    problem,
    busy,
    /** How many characters still fit; below zero, too many. */
    left,
    /** Whether the form says how many are left. */
    counting: left <= COUNTER_FROM,
    /** Words, pictures, or both; not before the pictures just picked are read. */
    canSend,
    /**
     * Sends the comment, or a sticker, which goes at once and alone: the words
     * stay then. `as`: a persona's or the group's actor id; `replyTo`: the
     * comment it answers. Answers with it as it is now under the post, or null
     * when nothing was sent, and the form says why.
     */
    async send({ stickerId, as, replyTo }: { stickerId?: string; as?: string; replyTo?: string } = {}): Promise<Comment | null> {
      if (store.getState().busy || files.reading || (!stickerId && !canSend)) return null
      store.setState({ busy: true, error: '' })
      try {
        const said = stickerId ? { text: '', images: [], stickerId } : { text, images: draft.ready() }
        const comment = await postComment(postId, { ...said, ...(replyTo && { replyTo }) }, as)
        if (!stickerId) {
          draft.clear()
          store.setState({ text: '', problem: '' })
        }
        return comment
      } catch (failure) {
        store.setState({ error: i18n.t('comments.sendFailed', { reason: errorText(failure) }) })
        return null
      } finally {
        store.setState({ busy: false })
      }
    },
  }
}
