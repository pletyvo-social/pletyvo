import { errorText } from '@pletyvo/api-client/api'
import type { Post } from '@pletyvo/types'
import { type ComponentProps, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PostCard } from './PostCard'
import styles from './PostList.module.css'

type CardProps = Omit<ComponentProps<typeof PostCard>, 'post' | 'onDelete'>

type Props = CardProps & {
  posts: Post[]
  /** Deletes the post, already confirmed; the list says when it fails. */
  onDelete: (post: Post) => Promise<void>
}

/**
 * Posts one under another. After a deletion it says so to screen readers
 * and moves focus to the next post, so keyboard users don't land on <body>.
 */
export function PostList({ posts, onDelete, ...card }: Props) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  async function remove(post: Post) {
    const at = posts.indexOf(post)
    const next = posts[at + 1] ?? posts[at - 1]
    setError('')
    try {
      await onDelete(post)
    } catch (failure) {
      setError(errorText(failure))
      return
    }
    setStatus(t('post.delete.done'))
    requestAnimationFrame(() => {
      const el = next && list.current?.querySelector<HTMLElement>(`[data-post-id="${next.id}"]`)
      el?.focus()
    })
  }

  return (
    <div ref={list} style={{ display: 'contents' }}>
      <p role="status" className="visually-hidden">
        {status}
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {t('post.delete.failed')} {error}
        </p>
      )}
      {posts.map((post) => (
        <PostCard key={post.id} post={post} onDelete={(p) => void remove(p)} {...card} />
      ))}
    </div>
  )
}
