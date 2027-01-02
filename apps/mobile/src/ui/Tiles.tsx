import { FlashList, type FlashListRef } from '@shopify/flash-list'
import type { ReactElement, Ref } from 'react'
import { View } from 'react-native'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { besideOthers } from './Grid'
import { PageScroll } from './PageScroll'
import { useSides } from './sides'
import { Text } from './Text'
import { usePull } from './usePull'

type Props<T> = {
  items: readonly T[]
  keyOf: (item: T) => string
  draw: (item: T, at: number) => ReactElement
  columns: number
  /** Between them, both ways. */
  gap: number
  /** The rest of the page: it scrolls with them. */
  above?: ReactElement
  below?: ReactElement | false
  /** What to say when there are none. */
  empty: string
  /** As `Screen` has it. */
  refresh: () => Promise<unknown>
  ref?: Ref<FlashListRef<T>>
}

/** A page of many parts of the same width, in rows: `Grid` for as many as one likes. Those of one row are as tall as the tallest of them. */
export function Tiles<T>({ items, keyOf, draw, columns, gap, above, below, empty, refresh, ref }: Props<T>) {
  const styles = useStyles()
  const sides = useSides()
  const { circle, notice } = usePull(refresh)
  return (
    <FlashList
      ref={ref}
      data={items}
      numColumns={columns}
      keyExtractor={keyOf}
      renderItem={({ item, index }) => (
        <View style={[styles.cell, besideOthers(index, columns, gap), { paddingBottom: gap }]}>{draw(item, index)}</View>
      )}
      drawDistance={500}
      ListHeaderComponent={
        <View style={styles.above}>
          {notice}
          {above}
        </View>
      }
      ListEmptyComponent={
        <Text tone="muted" style={styles.empty}>
          {empty}
        </Text>
      }
      ListFooterComponent={<>{below}</>}
      renderScrollComponent={PageScroll}
      refreshControl={circle}
      style={styles.page}
      contentContainerStyle={{
        paddingTop: space[3],
        paddingBottom: space[6],
        paddingLeft: sides.paddingLeft + space[4],
        paddingRight: sides.paddingRight + space[4],
      }}
    />
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  cell: { flexGrow: 1 },
  above: { gap: space[3], paddingBottom: space[4] },
  empty: { paddingVertical: space[4] },
}))
