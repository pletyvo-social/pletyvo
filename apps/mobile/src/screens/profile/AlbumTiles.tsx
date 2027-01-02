import type { AlbumUpload } from '@pletyvo/core/useAlbum'
import type { AlbumPhoto } from '@pletyvo/types'
import { Image } from 'expo-image'
import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, type GestureResponderEvent, Pressable, type PressableInstance, StyleSheet, View } from 'react-native'
import { radius, space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { IconButton, pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Text } from '../../ui/Text'
import { PhotoSquare } from './PhotoSquare'

type PhotoProps = {
  photo: AlbumPhoto
  /** Its number, from 1, and how many there are. */
  n: number
  count: number
  /** It stands for the album among others. */
  cover: boolean
  onOpen: (event: GestureResponderEvent) => void
  /** Opens what can be done with it, in one's own album. */
  onMenu?: () => void
  ref?: Ref<PressableInstance>
}

/** A photo in its album. */
export function PhotoTile({ photo, n, count, cover, onOpen, onMenu, ref }: PhotoProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const name = photo.image.altText || photo.caption || t('albums.openPhoto', { n, count })
  return (
    <View>
      <PhotoSquare ref={ref} image={photo.image} label={cover ? `${name}, ${t('albums.photo.cover')}` : name} onPress={onOpen} />
      {cover && (
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.mark}>
          <Text size="tiny" weight="strong" numberOfLines={1} maxFontSizeMultiplier={IN_TILE}>
            {t('albums.photo.cover')}
          </Text>
        </View>
      )}
      {onMenu && (
        <IconButton icon="more" size={18} label={t('albums.photo.menu', { n })} hitSlop={AROUND} onPress={onMenu} style={styles.menu} />
      )}
    </View>
  )
}

type UploadProps = {
  upload: AlbumUpload
  /** Opens what can be done with one that failed. */
  onMenu: () => void
}

/** A photo that isn't in the album yet: it is on its way, or didn't get there. */
export function UploadTile({ upload, onMenu }: UploadProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  const failed = upload.status === 'failed'
  return (
    // One and the same part before and after another try: a screen reader stays at it.
    <Pressable
      accessible
      accessibilityRole={failed ? 'button' : undefined}
      accessibilityLabel={failed ? `${t('albums.uploadFailed')}: ${upload.file.name}` : t('albums.uploading')}
      focusable={failed}
      onPress={failed ? onMenu : undefined}
      style={({ pressed }) => [styles.upload, pressed && failed && pressedStyle]}
    >
      <Image source={{ uri: upload.url }} contentFit="cover" recyclingKey={upload.key} style={styles.dimmed} />
      <View style={styles.sign}>{failed ? <Icon name="alert" size={22} color="like" /> : <ActivityIndicator color={colors.text} />}</View>
    </Pressable>
  )
}

/** The button on a photo, and how far around it a touch still counts: not beyond the photo. */
const MENU = 36
const CORNER = 6
const AROUND = { top: CORNER, right: CORNER, bottom: space[2], left: space[2] }
/** How much the words on a photo may grow: the longest of them fill it then. */
const IN_TILE = 1.2

const useStyles = themed((color) => ({
  menu: {
    position: 'absolute',
    top: CORNER,
    right: CORNER,
    minWidth: MENU,
    minHeight: MENU,
    borderRadius: radius.pill,
    backgroundColor: `${color.surface}eb`,
    boxShadow: `0 1px 4px ${color.shadow}40`,
  },
  mark: {
    position: 'absolute',
    left: CORNER,
    bottom: CORNER,
    maxWidth: '90%',
    paddingVertical: 2,
    paddingHorizontal: space[2],
    borderRadius: radius.pill,
    backgroundColor: `${color.surface}eb`,
  },
  upload: {
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 4,
    borderCurve: 'continuous',
    backgroundColor: color['surface-muted'],
  },
  dimmed: { ...StyleSheet.absoluteFill, opacity: 0.45 },
  sign: { padding: space[2], borderRadius: radius.pill, backgroundColor: `${color.surface}eb` },
}))
