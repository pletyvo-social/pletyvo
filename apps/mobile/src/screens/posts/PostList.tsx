import { errorText } from '@pletyvo/api-client/api'
import type { PostStream } from '@pletyvo/core/usePosts'
import type { Post } from '@pletyvo/types'
import { FlashList, type FlashListRef, type ListRenderItem } from '@shopify/flash-list'
import { type ReactElement, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AccessibilityInfo, type ScrollViewProps, View } from 'react-native'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { KeptFor, useShelf } from '../../ui/kept'
import { LoadState } from '../../ui/LoadState'
import { useSides } from '../../ui/sides'
import { Text } from '../../ui/Text'
import { usePull } from '../../ui/usePull'
import { deleteEverywhere, useDeleted } from './deleted'
import { PostCard } from './PostCard'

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
}

/** A page of posts, newest first: pulled down for what is new, with a button at its end for older ones. */
export function PostList({ of: stream, empty, only, wallHandle, showHandle, above, below }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const sides = useSides()
  const shelf = useShelf()
  const { circle, notice } = usePull(stream.refreshOrThrow)
  useDeleted(stream.remove)
  const posts = only ? stream.posts.filter(only) : stream.posts
  const place = usePlace(stream.start)

  const { pinChanged } = stream
  const showPin = useCallback((post: Post) => pinChanged(post), [pinChanged])
  const removePost = useCallback(
    async (post: Post) => {
      await deleteEverywhere(post)
      AccessibilityInfo.announceForAccessibility(t('post.delete.done'))
    },
    [t],
  )
  const drawPost: ListRenderItem<Post> = useCallback(
    ({ item }) => (
      <KeptFor key={item.id} shelf={shelf} id={item.id}>
        <PostCard post={item} wallHandle={wallHandle} showHandle={showHandle} onDelete={removePost} onPinChange={showPin} />
      </KeptFor>
    ),
    [shelf, wallHandle, showHandle, removePost, showPin],
  )

  return (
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
              onPress={stream.loadMore}
              style={styles.older}
            >
              {t(stream.more === 'loading' ? 'app.loading' : stream.more === 'failed' ? 'post.olderFailed' : 'post.older')}
            </Button>
          )}
          {below}
        </View>
      }
      refreshControl={circle}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={styles.page}
      contentContainerStyle={[styles.content, sides]}
    />
  )
}

/**
 * Where one is in the list when its posts change. At the top one sees what is
 * new; further down the post in view stays where it is; and once the posts have
 * started over, `start` being another one, the page begins at its top.
 */
function usePlace(start: number | undefined) {
  const list = useRef<FlashListRef<Post>>(null)
  const [atTop, setAtTop] = useState(true)
  const shown = useRef(start)

  useLayoutEffect(() => {
    if (shown.current !== undefined && shown.current !== start) list.current?.scrollToOffset({ offset: 0, animated: false })
    shown.current = start
  }, [start])

  const onScroll: ScrollViewProps['onScroll'] = ({ nativeEvent }) => {
    const top = nativeEvent.contentOffset.y < 10
    if (top === atTop) return
    // The list still knows which post it held last, and where: it isn't to go back there now.
    if (!top) list.current?.prepareForLayoutAnimationRender()
    setAtTop(top)
  }

  return { ref: list, onScroll, maintainVisibleContentPosition: { disabled: atTop } }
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
