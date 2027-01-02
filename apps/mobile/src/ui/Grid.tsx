import type { ReactElement } from 'react'
import { View, type ViewStyle } from 'react-native'

type Props = {
  columns: number
  gap: number
  children: readonly ReactElement[]
}

/** Parts of the same width, in rows, from edge to edge. */
export function Grid({ columns, gap, children }: Props) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: gap }}>
      {children.map((child, at) => (
        <View key={child.key} style={[{ width: `${Math.floor(10_000 / columns) / 100}%` }, besideOthers(at, columns, gap)]}>
          {child}
        </View>
      ))}
    </View>
  )
}

/**
 * The room at the sides of a part in a row of `columns`, all as wide: it leaves
 * a `gap` between them, and none at the edges. Without negative margins, which
 * Android's screen reader would read in a wrong order.
 */
export function besideOthers(at: number, columns: number, gap: number): ViewStyle {
  const column = at % columns
  return { paddingLeft: (gap * column) / columns, paddingRight: (gap * (columns - 1 - column)) / columns }
}
