import { ApiError, errorText } from '@pletyvo/api-client/api'
import { getPost } from '@pletyvo/core/posts'
import { useRead } from '@pletyvo/core/query/useRead'
import { router, useNavigation } from 'expo-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open } from '../../shell/open'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { LoadState } from '../../ui/LoadState'
import { leadReader } from '../../ui/reader'
import { Screen } from '../../ui/Screen'
import { Text } from '../../ui/Text'
import { deleteEverywhere } from './deleted'
import { PostCard } from './PostCard'
import { ThreadsOf, useThreads } from './threads'

/** One post on a page of its own, with its comments open. */
export function PostScreen({ id }: { id: string }) {
  const { t } = useTranslation()
  const { loaded, restart, refreshOrThrow } = useRead(['post', id], () => getPost(id))
  const page = useNavigation()
  const [gone, setGone] = useState(false)
  const { threads, ...comments } = useThreads(id)

  /** What was here before isn't shown any longer once its author has deleted it, or hidden it from this person. */
  async function refresh() {
    try {
      await refreshOrThrow()
      await comments.refreshOrThrow()
    } catch (error) {
      if (!isMissing(error)) throw error
      setGone(true)
    }
  }

  if (gone || (loaded.status === 'failed' && isMissing(loaded.error))) {
    return (
      <Screen>
        <Card>
          <Text>{t('postPage.notFound')}</Text>
          <Button variant="secondary" onPress={() => open('/feed')} style={{ alignSelf: 'flex-start' }}>
            {t('postPage.toFeed')}
          </Button>
        </Card>
      </Screen>
    )
  }
  return (
    <Screen refresh={refresh}>
      {loaded.status !== 'ready' ? (
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={restart}
        />
      ) : (
        <ThreadsOf threads={threads} posts={[loaded.data]}>
          <PostCard
            post={loaded.data}
            onDelete={async (post) => {
              await deleteEverywhere(post)
              leadReader(null, t('post.delete.done'))
              // The person may have gone on to another page meanwhile: they stay there.
              if (page.isFocused()) router.back()
              else setGone(true)
            }}
          />
        </ThreadsOf>
      )}
    </Screen>
  )
}

/** 400: what the address has is no id at all. */
const isMissing = (error: unknown) => error instanceof ApiError && [400, 404].includes(error.status)
