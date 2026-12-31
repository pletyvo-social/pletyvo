import { type PickerTab, readPickerTab, savePickerTab } from '@pletyvo/core/stickers'
import type { Sticker } from '@pletyvo/types'
import { useIsFocused } from 'expo-router'
import { type ReactElement, type RefObject, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BackHandler, type PressableInstance, View, type ViewInstance } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { type Edge, IconButton } from './Button'
import { EmojiGrid } from './EmojiGrid'
import { FilterTabs } from './FilterTabs'
import { useReveal } from './PageScroll'
import { spoken } from './spoken'
import { StickerGrid } from './StickerGrid'
import { useLead } from './useLead'
import type { Writing } from './WriteField'

const KINDS: PickerTab[] = ['emoji', 'stickers']

type Options = {
  /** Where the emoji go. */
  field: RefObject<Writing | null>
  /** Without it there are emoji only. */
  onSticker?: (sticker: Sticker) => void
  /** As `StickerGrid` has them. */
  group?: string
  warn?: boolean
  disabled?: boolean
  /** The button stands at this edge. */
  edge?: Edge
}

/**
 * Emoji and stickers beside a field: a button, and the dock that it opens
 * under the form, in place of the keyboard. An emoji goes in at the cursor and
 * the dock stays; a sticker closes it. Call `close` as one goes on writing.
 */
export function usePicker({ field, onSticker, group, warn, disabled = false, edge }: Options): {
  button: ReactElement
  dock: ReactElement | null
  close: () => void
} {
  const { t } = useTranslation()
  const styles = useStyles()
  const reveal = useReveal()
  const lead = useLead()
  const inView = useIsFocused()
  const opener = useRef<PressableInstance>(null)
  const dock = useRef<ViewInstance>(null)
  const [open, setOpen] = useState(false)
  if (disabled && open) setOpen(false)
  const kinds: PickerTab[] = onSticker ? KINDS : ['emoji']
  const [chosen, choose] = useState<PickerTab>('emoji')
  const kind = kinds.includes(chosen) ? chosen : 'emoji'
  const title = t(onSticker ? 'picker.title' : 'picker.emoji')
  const close = () => setOpen(false)

  // Android's back button closes what was opened last.
  useEffect(() => {
    if (!open || !inView) return
    const { remove } = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false)
      return true
    })
    return remove
  }, [open, inView])

  async function toggle() {
    if (open) {
      close()
      field.current?.focus()
      return
    }
    // What was open last, in any of the forms.
    choose(readPickerTab(KINDS))
    setOpen(true)
    await KeyboardController.dismiss()
    reveal(dock.current)
    lead(() => opener.current)
  }

  return {
    close,
    button: (
      <IconButton
        ref={opener}
        icon="sticker"
        edge={edge}
        color={open ? 'link' : 'text-muted'}
        label={title}
        disabled={disabled}
        {...spoken('button', { expanded: open, disabled })}
        onPress={() => void toggle()}
      />
    ),
    dock: open ? (
      <View
        ref={dock}
        testID="picker"
        style={styles.dock}
        // While the keyboard still covers the page, or one looks for something with it, the page is where it should be.
        onLayout={() => {
          if (!KeyboardController.isVisible()) reveal(dock.current)
        }}
      >
        {kinds.length > 1 && (
          <FilterTabs
            label={title}
            value={kind}
            options={kinds.map((value) => ({ value, label: t(`picker.${value}`) }))}
            onChange={(value) => {
              choose(value)
              savePickerTab(value)
            }}
          />
        )}
        {kind === 'emoji' ? (
          <EmojiGrid onPick={(emoji) => field.current?.insert(emoji)} />
        ) : (
          <StickerGrid
            group={group}
            warn={warn}
            onPick={(sticker) => {
              close()
              lead(() => opener.current)
              onSticker?.(sticker)
            }}
          />
        )}
      </View>
    ) : null,
  }
}

const useStyles = themed((color) => ({
  dock: { gap: space[2], paddingTop: space[2], borderTopWidth: 1, borderColor: color.border },
}))
