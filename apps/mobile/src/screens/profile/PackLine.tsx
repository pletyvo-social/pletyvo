import { audienceOf } from '@pletyvo/core/stickers'
import type { Pack } from '@pletyvo/types'
import { Image } from 'expo-image'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { useColumns } from '../../theme/growth'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Text } from '../../ui/Text'

/** So many of its stickers are enough to know a pack by. */
const SHOWN = 3
const SIDE = 44
const BETWEEN = 2

type Props = {
  pack: Pack
  onOpen: () => void
  /** What one can do with it, at the end of the line. */
  children?: ReactNode
}

/** A sticker pack in a list: its first stickers, its name and who can open it. It opens when touched, unless it isn't for this person any more. */
export function PackLine({ pack, onOpen, children }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  /** The name stands under the stickers where a word of it would break beside them. */
  const stacked = useColumns(2) === 1
  const { available, name, stickers } = pack
  const audience = t(`stickers.${audienceOf(pack)}`)
  return (
    <View style={styles.line}>
      {available ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[name, audience, `${t('stickers.title')}: ${stickers.length}`].join('. ')}
          onPress={onOpen}
          style={({ pressed }) => [styles.pack, stacked && styles.stacked, pressed && pressedStyle]}
        >
          <View style={styles.strip}>
            {stickers.slice(0, SHOWN).map(({ id, smallUrl }) => (
              <Image key={id} testID="sticker" source={{ uri: smallUrl }} contentFit="contain" recyclingKey={id} style={styles.sticker} />
            ))}
          </View>
          <View style={[styles.words, stacked && styles.under]}>
            <Text weight="strong">{name}</Text>
            <Text size="small" tone="muted">
              {`${audience} · ${stickers.length}`}
            </Text>
          </View>
        </Pressable>
      ) : (
        <View style={[styles.pack, stacked && styles.stacked]}>
          <View style={styles.strip}>
            <View style={[styles.sticker, styles.closed]}>
              <Icon name="lock" size={20} color="text-muted" />
            </View>
          </View>
          <Text tone="muted" style={[styles.words, stacked && styles.under]}>
            {t('stickers.locked')}
          </Text>
        </View>
      )}
      {children}
    </View>
  )
}

const useStyles = themed(() => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingVertical: space[2] },
  pack: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space[3] },
  stacked: { flexDirection: 'column', alignItems: 'flex-start', gap: space[1] },
  // As wide for a pack of one: the names stand under each other.
  strip: { width: SHOWN * SIDE + (SHOWN - 1) * BETWEEN, flexDirection: 'row', gap: BETWEEN },
  sticker: { width: SIDE, height: SIDE },
  closed: { alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  under: { flex: 0, alignSelf: 'stretch' },
}))
