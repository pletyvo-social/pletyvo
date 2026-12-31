import { errorText } from '@pletyvo/api-client/api'
import type { PostVisibility, Sticker } from '@pletyvo/types'
import { createStore, useStore } from 'zustand'
import { POST_LIMITS, type PostDraft } from '../posts'
import { type DraftDevice, draftFiles, useDraftFiles } from './draftFiles'

/** A counter shows once this much of the limit is used. */
const COUNTER_FROM = 0.9

type State = {
  text: string
  /** Goes alone, without photos. */
  sticker: Sticker | null
  visibility: PostVisibility
  /** Why the post couldn't go, or a photo couldn't join it. */
  error: string
  /** It is being posted. */
  busy: boolean
}

const BLANK: State = { text: '', sticker: null, visibility: 'public', error: '', busy: false }

export type PostForm = ReturnType<typeof postForm>

/** What someone is about to post. It lasts as long as the app keeps it, whether its form shows or not. */
export function postForm(device: DraftDevice) {
  const store = createStore<State>()(() => BLANK)
  const files = draftFiles({ kind: 'post', limit: POST_LIMITS.media, device, onProblem: (error) => store.setState({ error }) })
  return {
    store,
    files,
    /** Whether something would be lost with it. */
    begun: () => store.getState().text.trim() !== '' || store.getState().sticker !== null || files.any(),
  }
}

export function usePostForm({ store, files: draft }: PostForm) {
  const { text, sticker, visibility, error, busy } = useStore(store)
  const files = useDraftFiles(draft, busy || !!sticker)
  const length = [...text.trim()].length
  const left = POST_LIMITS.text - length
  const something = length > 0 || files.images.length > 0 || !!sticker
  const canSubmit = something && left >= 0 && !files.reading && !files.unsent

  return {
    text,
    write: (words: string) => store.setState({ text: words }),
    files,
    sticker,
    setSticker: (item: Sticker | null) => store.setState({ sticker: item }),
    visibility,
    setVisibility: (audience: PostVisibility) => store.setState({ visibility: audience }),
    error,
    busy,
    /** How many characters still fit; below zero, too many. */
    left,
    /** Whether the form says how many are left. */
    counting: length >= POST_LIMITS.text * COUNTER_FROM,
    /** Words, photos and videos (all uploaded), or a sticker. */
    canSubmit,
    /** Hands the post to `publish`: true once it is out and the form is blank again. Else it stays, with the reason. */
    async submit(publish: (post: PostDraft) => Promise<void>): Promise<boolean> {
      if (!canSubmit || store.getState().busy) return false
      store.setState({ busy: true, error: '' })
      try {
        await publish({ ...(sticker && { stickerId: sticker.id }), text: text.trim(), visibility, images: draft.ready() })
      } catch (failure) {
        store.setState({ busy: false, error: errorText(failure) })
        return false
      }
      draft.clear()
      store.setState(BLANK)
      return true
    },
  }
}
