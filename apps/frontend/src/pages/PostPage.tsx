import { ApiError, errorText } from '@pletyvo/api-client/api'
import { deletePost, getPost } from '@pletyvo/core/posts'
import { useRead } from '@pletyvo/core/query/useRead'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { Card } from '../components/Card'
import { buttonClassName } from '../components/buttonClassName'
import { LoadState } from '../components/LoadState'
import { PostList } from '../components/PostList'
import page from './Page.module.css'
import styles from './PostPage.module.css'

/** One post with its comments open: where a post's own address (`/p/:id`) leads. */
export function PostPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { loaded, restart } = useRead(['post', id], () => getPost(id))
  // The delete takes a moment; leaving meanwhile must not pull the person back.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  // An id that isn't an id (400) is as good as a post that isn't there.
  const missing =
    loaded.status === 'failed' && loaded.error instanceof ApiError && (loaded.error.status === 404 || loaded.error.status === 400)

  return (
    <main className={page.stack}>
      <h1 className={styles.title}>{t('postPage.title')}</h1>
      {missing ? (
        <Card className={styles.missing}>
          <p>{t('postPage.notFound')}</p>
          <Link to="/feed" className={buttonClassName('secondary')}>
            {t('postPage.toFeed')}
          </Link>
        </Card>
      ) : loaded.status !== 'ready' ? (
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={restart}
        />
      ) : (
        <PostList
          posts={[loaded.data]}
          showServer
          commentsOpenAtStart
          onDelete={async (post) => {
            await deletePost(post)
            if (here.current) void navigate('/feed', { replace: true })
          }}
        />
      )}
    </main>
  )
}
