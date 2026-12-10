import { type ComponentProps, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Post } from '../mocks/data'
import { PostCard } from './PostCard'

type CardProps = Omit<ComponentProps<typeof PostCard>, 'post' | 'onDelete'>

type Props = CardProps & {
  posts: Post[]
  /** Removes the post; it is already confirmed. */
  onDelete: (post: Post) => void
}

/**
 * Posts one under another. After a deletion it says so to screen readers
 * and moves focus to the next post, so keyboard users don't land on <body>.
 */
export function PostList({ posts, onDelete, ...card }: Props) {
  const { t } = useTranslation()
  const list = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('')

  function remove(post: Post) {
    const at = posts.indexOf(post)
    const next = posts[at + 1] ?? posts[at - 1]
    onDelete(post)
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
      {posts.map((post) => (
        <PostCard key={post.id} post={post} onDelete={remove} {...card} />
      ))}
    </div>
  )
}
