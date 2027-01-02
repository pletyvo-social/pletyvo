import { useTranslation } from 'react-i18next'
import { useWindowDimensions, View } from 'react-native'
import { radius, space } from '../theme/sizes'
import { themed } from '../theme/themed'
import { IconButton } from './Button'
import { useCovered, useSides } from './sides'
import { LiveText } from './Text'

/** What has come of something that isn't in view any more, over the end of the page: it stays until `onClose`, or until whoever says it takes it back. */
export function Toast({ children, onClose }: { children: string; onClose: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { paddingLeft, paddingRight } = useSides()
  const covered = useCovered()
  const around = (useWindowDimensions().width - WIDEST) / 2
  const place = { bottom: covered + space[3], left: Math.max(paddingLeft + space[4], around), right: Math.max(paddingRight + space[4], around) }
  return (
    <View testID="toast" style={[styles.toast, place]}>
      <View style={styles.words}>
        <LiveText tone="surface" selectable>
          {children}
        </LiveText>
      </View>
      <IconButton icon="close" size={18} color="surface" label={t('photo.close')} onPress={onClose} />
    </View>
  )
}

/** On a phone that lies on its side it is in the middle, no wider than this. */
const WIDEST = 520

const useStyles = themed((color) => ({
  toast: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderRadius: radius.md,
    borderCurve: 'continuous',
    backgroundColor: color.text,
    boxShadow: `0 8px 24px ${color.shadow}4d`,
  },
  words: { flex: 1, paddingVertical: space[3], paddingLeft: space[4] },
}))
