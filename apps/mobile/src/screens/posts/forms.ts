import { onSignedOut } from '@pletyvo/api-client/session'
import { type CommentForm, commentForm } from '@pletyvo/core/drafts/commentForm'
import { type PostForm, postForm } from '@pletyvo/core/drafts/postForm'
import { keepUnsaved } from '@pletyvo/core/unsaved'
import type { Comment } from '@pletyvo/types'
import { createStore, type StoreApi } from 'zustand'
import { phoneFiles } from '../../device/draftFiles'

/*
 * What someone is writing: one form for each place it goes to. On a phone the
 * part that shows it comes and goes: another page is opened, the list uses its
 * row for another post, the system changes the size of its text. So the forms
 * are here, in memory only, until what is in them is sent or the person signs
 * out.
 */

type Kept<Form> = { form: Form; close: () => void }

/** What someone says under a post, and whom they answer there. */
export type AnswerForm = CommentForm & { answering: StoreApi<{ to: Comment | null }> }

/** By wall. */
const posts = new Map<string, Kept<PostForm>>()
/** By post. */
const comments = new Map<string, Kept<AnswerForm>>()

function formFor<Form extends PostForm | CommentForm>(place: string, forms: Map<string, Kept<Form>>, make: () => Form): Form {
  const known = forms.get(place)
  if (known) return known.form
  const form = make()
  forms.set(place, { form, close: form.files.open() })
  return form
}

/** The form for a new post on this wall: a username, a group's slug, or `me`. */
export const postFormOf = (wall: string): PostForm => formFor(wall, posts, () => postForm(phoneFiles))

/** The form for a comment on this post. */
export const commentFormOf = (postId: string): AnswerForm =>
  formFor(postId, comments, () => ({ ...commentForm(postId, phoneFiles), answering: createStore(() => ({ to: null })) }))

/** The post is gone, and what was being said under it has nowhere to go. */
export function forgetComments(postId: string): void {
  comments.get(postId)?.close()
  comments.delete(postId)
}

const all = () => [...posts.values(), ...comments.values()]

keepUnsaved(() => all().some(({ form }) => form.begun()))

onSignedOut(() => {
  all().forEach(({ close }) => close())
  posts.clear()
  comments.clear()
})
