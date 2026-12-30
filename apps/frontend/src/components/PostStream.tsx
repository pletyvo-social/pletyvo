import { errorText } from '@pletyvo/api-client/api'
import { deletePost } from '@pletyvo/core/posts'
import type { PostStream as Stream } from '@pletyvo/core/usePosts'
import type { Post } from '@pletyvo/types'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { LoadState } from './LoadState'
import { PostList } from './PostList'
import styles from './PostList.module.css'
import page from '../pages/Page.module.css'

type Props = Omit<ComponentProps<typeof PostList>, 'posts' | 'onDelete'> & {
  stream: Stream
  /** Shown when there are no posts at all. */
  empty: string
  /** Shows only some of the loaded posts, e.g. a feed tab. */
  filter?: (post: Post) => boolean
  onDeleted?: (post: Post) => void
}

/** A wall's or the feed's posts: loading, the list, and older pages on request. */
export function PostStream({ stream, empty, filter, onDeleted, ...list }: Props) {
  const { t } = useTranslation()
  if (stream.status !== 'ready') {
    return (
      <LoadState
        failed={stream.status === 'failed'}
        message={stream.status === 'failed' ? errorText(stream.error) : undefined}
        onRetry={stream.retry}
      />
    )
  }

  const posts = filter ? stream.posts.filter(filter) : stream.posts
  return (
    <>
      {posts.length === 0 && stream.more === 'done' && <p className={`${page.mutedText} ${styles.empty}`}>{empty}</p>}
      <PostList
        posts={posts}
        onDelete={async (post) => {
          await deletePost(post)
          stream.remove(post)
          onDeleted?.(post)
        }}
        onPinChange={stream.pinChanged}
        {...list}
      />
      {stream.more !== 'done' && (
        <div className={styles.older}>
          <Button variant="secondary" onClick={stream.loadMore} disabled={stream.more === 'loading'}>
            {stream.more === 'loading' ? t('app.loading') : stream.more === 'failed' ? t('post.olderFailed') : t('post.older')}
          </Button>
        </div>
      )}
    </>
  )
}
