import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { Card } from '../components/Card'
import { buttonClassName } from '../components/buttonClassName'
import { LoadState } from '../components/LoadState'
import { PostList } from '../components/PostList'
import { ApiError, errorText } from '../lib/api'
import { deletePost, getPost, type Post } from '../lib/posts'
import page from './Page.module.css'
import styles from './PostPage.module.css'

type Loaded = { status: 'loading' } | { status: 'failed'; error: unknown } | { status: 'ready'; post: Post }

/** One post with its comments open: where a post's own address (`/p/:id`) leads. */
export function PostPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [attempt, setAttempt] = useState(0)
  // The delete takes a moment; leaving meanwhile must not pull the person back.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const key = `${id}#${attempt}`
  const [result, setResult] = useState<{ key: string; loaded: Loaded } | null>(null)

  useEffect(() => {
    let live = true
    getPost(id).then(
      (post) => live && setResult({ key, loaded: { status: 'ready', post } }),
      (error: unknown) => live && setResult({ key, loaded: { status: 'failed', error } }),
    )
    return () => {
      live = false
    }
  }, [id, key])

  const loaded: Loaded = result?.key === key ? result.loaded : { status: 'loading' }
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
          onRetry={() => setAttempt((n) => n + 1)}
        />
      ) : (
        <PostList
          posts={[loaded.post]}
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
