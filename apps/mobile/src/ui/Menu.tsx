import type { ThemeToken } from '@pletyvo/core/themes'
import { type ReactNode, type Ref, useRef, useState } from 'react'
import { type PressableInstance, View } from 'react-native'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { type Edge, IconButton } from './Button'
import type { IconName } from './Icon'
import { Row } from './Row'
import { Sheet } from './Sheet'

export type MenuItem = { id: string; label: string; icon: IconName; onSelect: () => void }
/** A line between groups of items. */
export type MenuSeparator = { id: string; separator: true }
export type MenuEntry = MenuItem | MenuSeparator

type Props = {
  items: MenuEntry[]
  /** Names the button for a screen reader, and heads the list. */
  label: string
  /** The button's own colour. */
  color?: ThemeToken
  /** The button stands in a line of small ones. */
  small?: boolean
  /** The button stands at this edge. */
  edge?: Edge
  /** Set to open and close it from outside (a long press on a message, say): it then has no button. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  /** Above the items: quick reactions, say. Its `close` is for what is picked there. */
  top?: (close: () => void) => ReactNode
  /** Its button. */
  ref?: Ref<PressableInstance>
}

/** A button that opens a list of actions, in a sheet. */
export function Menu({ items, label, color, small = false, edge, open: openFromOutside, onOpenChange, disabled, top, ref }: Props) {
  const styles = useStyles()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openFromOutside ?? ownOpen
  const setOpen = (value: boolean) => {
    if (openFromOutside === undefined) setOwnOpen(value)
    onOpenChange?.(value)
  }
  /** Done once the list is gone: it may open a sheet or a question of its own. */
  const picked = useRef<(() => void) | null>(null)

  return (
    <>
      {openFromOutside === undefined && (
        <IconButton
          ref={ref}
          icon="more"
          size={small ? 18 : 20}
          narrow={small}
          edge={edge}
          color={color ?? 'text-muted'}
          label={label}
          disabled={disabled}
          onPress={() => setOpen(true)}
        />
      )}
      <Sheet
        title={label}
        open={open}
        onClose={() => setOpen(false)}
        onClosed={() => {
          const act = picked.current
          picked.current = null
          act?.()
        }}
      >
        {top?.(() => setOpen(false))}
        <View accessibilityRole="menu">
          {items.map((item) =>
            'separator' in item ? (
              <View key={item.id} style={styles.separator} />
            ) : (
              <Row
                key={item.id}
                label={item.label}
                icon={item.icon}
                onPress={() => {
                  picked.current = item.onSelect
                  setOpen(false)
                }}
              />
            ),
          )}
        </View>
      </Sheet>
    </>
  )
}

const useStyles = themed((color) => ({
  separator: { height: 1, marginVertical: space[1], backgroundColor: color.border },
}))
