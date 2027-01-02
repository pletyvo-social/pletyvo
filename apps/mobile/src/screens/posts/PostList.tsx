import { errorText } from '@pletyvo/api-client/api'
import type { PostStream } from '@pletyvo/core/usePosts'
import type { Post } from '@pletyvo/types'
import { FlashList, type FlashListRef, type ListRenderItem } from '@shopify/flash-list'
import { type ReactElement, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { type ScrollViewProps, View, type ViewInstance } from 'react-native'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { KeptFor, useShelf } from '../../ui/kept'
import { LoadState } from '../../ui/LoadState'
import { PageScroll } from '../../ui/PageScroll'
import { useSides } from '../../ui/sides'
import { Text } from '../../ui/Text'
import { useLead } from '../../ui/useLead'
import { usePull } from '../../ui/usePull'
import { deleteEverywhere, useDeleted } from './deleted'
import { PostCard } from './PostCard'
import { ThreadsOf, useThreads } from './threads'

type Props = {
  of: PostStream
  /** What to say when there are none. */
  empty: string
  /** Only these of them. */
  only?: (post: Post) => boolean
  /** As `PostCard` has them. */
  wallHandle?: string | null
  showHandle?: boolean
  /** The rest of the page: it scrolls with the posts. */
  above?: ReactElement
  below?: ReactElement
  /** Reads that again too, as `Screen` has it. */
  refresh?: () => Promise<unknown>
}

/** A page of posts, newest first: pulled down for what is new, with a button at its end for older ones. */
export function PostList({ of: stream, empty, only, wallHandle, showHandle, above, below, refresh }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const sides = useSides()
  const shelf = useShelf()
  const { threads, ...comments } = useThreads()
  const { circle, notice } = usePull(async () => {
    await Promise.all([stream.refreshOrThrow(), refresh?.()])
    await comments.refreshOrThrow()
  })
  useDeleted(stream.remove)
  const posts = only ? stream.posts.filter(only) : stream.posts
  const place = usePlace(posts, stream.start)

  const { pinChanged } = stream
  const lead = useLead()
  /** The names in the posts that are drawn: a screen reader goes on at one of them. */
  const names = useRef(new Map<string, ViewInstance>())
  const listed = useRef(posts)
  useLayoutEffect(() => {
    listed.current = posts
  })
  /** The last post when older ones were asked for: their button goes far down, or away. */
  const asked = useRef<string | null>(null)
  useEffect(() => {
    if (stream.more === 'loading' || asked.current === null) return
    const { current: before } = asked
    asked.current = null
    const older = listed.current[listed.current.findIndex(({ id }) => id === before) + 1]
    if (older) lead(() => names.current.get(older.id))
  }, [stream.more, posts, lead])

  const showPin = useCallback((post: Post) => pinChanged(post), [pinChanged])
  const removePost = useCallback(
    async (post: Post) => {
      const { current: before } = listed
      const at = before.findIndex(({ id }) => id === post.id)
      const next = before[at + 1] ?? before[at - 1]
      await deleteEverywhere(post)
      lead(next ? () => names.current.get(next.id) : null, t('post.delete.done'))
    },
    [t, lead],
  )
  const drawPost: ListRenderItem<Post> = useCallback(
    ({ item }) => (
      <KeptFor key={item.id} shelf={shelf} id={item.id}>
        <PostCard
          post={item}
          wallHandle={wallHandle}
          showHandle={showHandle}
          onDelete={removePost}
          onPinChange={showPin}
          start={(name) => void (name ? names.current.set(item.id, name) : names.current.delete(item.id))}
        />
      </KeptFor>
    ),
    [shelf, wallHandle, showHandle, removePost, showPin],
  )

  return (
    <ThreadsOf threads={threads} posts={stream.posts}>
      <FlashList
        {...place}
        data={posts}
        renderItem={drawPost}
        keyExtractor={(post) => post.id}
        ItemSeparatorComponent={Gap}
        // About a post more than what is in view: a quick flick of a finger is not to run past what is drawn.
        drawDistance={500}
        ListHeaderComponent={
          <>
            {notice && <View style={styles.notice}>{notice}</View>}
            {above}
          </>
        }
        ListEmptyComponent={
          stream.status !== 'ready' ? (
            <LoadState
              failed={stream.status === 'failed'}
              message={stream.status === 'failed' ? errorText(stream.error) : undefined}
              onRetry={stream.retry}
            />
          ) : stream.more === 'done' ? (
            <Text tone="muted" style={styles.empty}>
              {empty}
            </Text>
          ) : null
        }
        ListFooterComponent={
          <View style={styles.end}>
            {stream.status === 'ready' && stream.more !== 'done' && (
              <Button
                variant="secondary"
                busy={stream.more === 'loading'}
                onPress={() => {
                  asked.current = posts.at(-1)?.id ?? null
                  stream.loadMore()
                }}
                style={styles.older}
              >
                {t(stream.more === 'loading' ? 'app.loading' : stream.more === 'failed' ? 'post.olderFailed' : 'post.older')}
              </Button>
            )}
            {below}
          </View>
        }
        renderScrollComponent={PageScroll}
        refreshControl={circle}
        keyboardShouldPersistTaps="handled"
        style={styles.page}
        contentContainerStyle={[styles.content, sides]}
      />
    </ThreadsOf>
  )
}

/**
 * Where one is in the list when its posts change. While what is above them is in
 * view, one sees what is new; further down the post in view stays where it is; and
 * once the posts have started over, `start` being another one, the page begins at
 * its top.
 */
function usePlace(posts: readonly Post[], start: number | undefined) {
  const list = useRef<FlashListRef<Post>>(null)
  const scrolled = useRef(0)
  const shown = useRef(start)

  // The list holds the post in view where it is, unless it is told not to before
  // it lays these out. It has a switch for that too, but one that adds a part to
  // it, and then an iPhone takes the cursor from a field in the list.
  useInsertionEffect(() => {
    if (scrolled.current < Math.max(10, list.current?.getFirstItemOffset() ?? 0)) list.current?.prepareForLayoutAnimationRender()
  }, [posts])

  useLayoutEffect(() => {
    if (shown.current !== undefined && shown.current !== start) list.current?.scrollToOffset({ offset: 0, animated: false })
    shown.current = start
  }, [start])

  const onScroll: ScrollViewProps['onScroll'] = ({ nativeEvent }) => {
    scrolled.current = nativeEvent.contentOffset.y
  }

  return { ref: list, onScroll }
}

const Gap = () => <View style={{ height: 10 }} />

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  content: { paddingBottom: space[6] },
  notice: { paddingTop: space[3], paddingHorizontal: space[4] },
  empty: { textAlign: 'center', paddingVertical: space[6], paddingHorizontal: space[4] },
  end: { gap: 10, paddingTop: 10 },
  older: { alignSelf: 'center' },
}))
