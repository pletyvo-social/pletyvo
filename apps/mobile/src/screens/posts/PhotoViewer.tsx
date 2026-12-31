import { PULL_TO_CLOSE } from '@pletyvo/core/photoGesture'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { Image } from 'expo-image'
import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native'
import { GestureDetector } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { shareAddress } from '../../device/files'
import { settings } from '../../device/settings'
import { radius, space, textSizes, TOUCH } from '../../theme/sizes'
import { ActorAvatar } from '../../ui/ActorAvatar'
import { Avatar } from '../../ui/Avatar'
import { pressedStyle } from '../../ui/Button'
import { Icon, type IconName } from '../../ui/Icon'
import { LiveText, Text } from '../../ui/Text'
import { GAP, type PhotoHand, type Size, usePhotoHand } from './photoHand'
import { forgetPhotos, handedPhotos, leavePhotos, type Photo, type PhotoAbout, type PhotoViewing } from './viewing'

/** Dark whatever the scheme, as a photo looks best: colours of its own, the web viewer's. */
const GROUND = '#14100c'
const INK = '#f6efe4'
const MUTED = '#cfc3b2'
const FAINT = 'rgba(255, 255, 255, 0.1)'

/** More photos than this are small pictures in a row, not dots. */
const MAX_DOTS = 10
/** The lines of a caption that are shown before one asks for all of them. */
const LINES = 3
/** How wide the words are beside a photo on a phone that lies on its side. */
const BESIDE = 264

/** Set once someone here has closed a photo by pulling it down: they need no words about it any more. */
const PULLED = 'photo pulled'

const close = () => (router.canGoBack() ? router.back() : router.replace('/'))

/** The photos that were handed to it, over the page they are on. Without any, there is nothing to stay for. */
export function PhotoViewer() {
  const [viewing] = useState(handedPhotos)
  useEffect(() => {
    forgetPhotos()
    if (!viewing) close()
    return () => leavePhotos(viewing)
  }, [viewing])
  return viewing && <Viewer {...viewing} />
}

/** The size of a photo that is whole in the frame. */
function fit({ width, height }: Size, frame: Size): Size {
  const scale = Math.min(frame.width / width, frame.height / height)
  return { width: width * scale, height: height * scale }
}

function Viewer({ photos, index: first, about }: PhotoViewing) {
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()
  const window = useWindowDimensions()
  /** The phone lies on its side: the words go beside the photo, which needs all the height there is. */
  const lies = window.width > window.height
  const [index, setIndex] = useState(first)
  const [frame, setFrame] = useState<Size | null>(null)
  /** What the photos themselves said of their size, by address. */
  const [sizes, setSizes] = useState<Record<string, Size>>({})
  /** The ones that couldn't be loaded. */
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const photo = photos[index]
  const count = photos.length
  const counter = t('photo.counter', { n: index + 1, count })

  const sizeOf = (each: Photo, inside: Size): Size => {
    const own = each.width && each.height ? { width: each.width, height: each.height } : sizes[each.url]
    return own ? fit(own, inside) : inside
  }
  const shown = frame ?? { width: 0, height: 0 }
  const closeByHand = (pulled: boolean) => {
    if (pulled) settings.set(PULLED, 'yes')
    close()
  }
  const hand = usePhotoHand({ index, count, frame: shown, picture: sizeOf(photo, shown), onTurn: setIndex, onClose: closeByHand })
  const { gesture, strip, pull, zoom, turnTo } = hand

  // The page under it shows only while it is pulled down.
  const ground = useAnimatedStyle(() => ({ opacity: 1 - 0.65 * Math.min(1, pull.get() / (PULL_TO_CLOSE * 2)) }))
  const bars = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, pull.get() / (PULL_TO_CLOSE * 2)) }))
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: strip.get() }, { translateY: pull.get() }] }))
  // An enlarged photo stays between the bars, and the next one out of the words beside it; one that is pulled down leaves its frame.
  const edges = useAnimatedStyle(() => ({ overflow: lies || zoom.get().scale > 1 ? 'hidden' : 'visible' }))

  const steps = [
    ...(index < count - 1 ? [{ name: 'increment', label: t('photo.next') }] : []),
    ...(index > 0 ? [{ name: 'decrement', label: t('photo.previous') }] : []),
  ]

  const bar = (
    <Animated.View style={[styles.bar, { paddingTop: insets.top + space[3] }, bars]}>
      <RoundButton icon="close" label={t('photo.close')} onPress={close} />
      <View style={styles.middle}>
        {(count > 1 || !about) && (
          <Text size="small" weight="medium" style={styles.counter}>
            {count > 1 ? counter : t('photo.title')}
          </Text>
        )}
      </View>
      <SaveButton key={photo.url} address={photo.url} />
    </Animated.View>
  )
  const foot = (
    <Animated.View style={[lies ? styles.beside : { maxHeight: window.height / 2 }, bars]}>
      {count > 1 && (count > MAX_DOTS ? <Thumbnails photos={photos} index={index} onPick={turnTo} /> : <Dots count={count} index={index} onPick={turnTo} />)}
      <ScrollView style={lies ? styles.beside : styles.below} contentContainerStyle={{ paddingBottom: insets.bottom }} alwaysBounceVertical={false} indicatorStyle="white">
        <Foot photo={photo} about={about} />
      </ScrollView>
    </Animated.View>
  )

  return (
    <View style={[styles.page, lies && styles.row]} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Animated.View style={[styles.ground, ground]} />
      {!lies && bar}
      <View
        testID="frame"
        style={[styles.frame, lies && { marginLeft: insets.left }]}
        onLayout={({ nativeEvent: { layout } }) => setFrame({ width: layout.width, height: layout.height })}
      >
        <GestureDetector gesture={gesture}>
          <Animated.View
            collapsable={false}
            accessible
            accessibilityRole={count > 1 ? 'adjustable' : 'image'}
            accessibilityLabel={photo.altText || t('photo.title')}
            accessibilityValue={count > 1 ? { text: counter } : undefined}
            accessibilityActions={steps}
            onAccessibilityAction={({ nativeEvent }) => turnTo(index + (nativeEvent.actionName === 'increment' ? 1 : -1))}
            style={[StyleSheet.absoluteFill, edges]}
          >
            {frame && (
              <Animated.View style={[StyleSheet.absoluteFill, row]}>
                {photos.slice(Math.max(0, index - 1), index + 2).map((each, n) => {
                  const at = Math.max(0, index - 1) + n
                  return (
                    <View key={`${at} ${each.url}`} style={[styles.place, frame, { left: at * (frame.width + GAP) }]}>
                      <Shown
                        photo={each}
                        size={sizeOf(each, frame)}
                        zoom={at === index ? zoom : null}
                        failed={failed[each.url] ?? false}
                        onSize={(size) => setSizes((known) => ({ ...known, [each.url]: size }))}
                        onFail={() => setFailed((known) => ({ ...known, [each.url]: true }))}
                      />
                    </View>
                  )
                })}
              </Animated.View>
            )}
          </Animated.View>
        </GestureDetector>
        {failed[photo.url] && (
          <View style={styles.failure} pointerEvents="box-none">
            <LiveText size="small" style={styles.failureWords}>
              {t('photo.failed')}
            </LiveText>
            <Pressable
              accessibilityRole="button"
              onPress={() => setFailed((known) => ({ ...known, [photo.url]: false }))}
              style={({ pressed }) => [styles.retry, pressed && pressedStyle]}
            >
              <Text weight="strong" style={styles.ink}>
                {t('app.retry')}
              </Text>
            </Pressable>
          </View>
        )}
      </View>
      {lies ? (
        <View style={{ width: BESIDE + insets.right, paddingRight: insets.right }}>
          {bar}
          {foot}
        </View>
      ) : (
        foot
      )}
    </View>
  )
}

type ShownProps = {
  photo: Photo
  size: Size
  /** Only the photo in view can be enlarged. */
  zoom: PhotoHand['zoom'] | null
  failed: boolean
  onSize: (size: Size) => void
  onFail: () => void
}

/** One photo: its small copy, blurred, until all of it is there. */
function Shown({ photo, size, zoom, failed, onSize, onFail }: ShownProps) {
  const [loaded, setLoaded] = useState(false)
  const moved = useAnimatedStyle(() => {
    const { x, y, scale } = zoom?.get() ?? { x: 0, y: 0, scale: 1 }
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] }
  })
  return (
    <Animated.View testID={zoom ? 'zoomed' : undefined} style={[size, moved]}>
      {photo.smallUrl && !loaded && (
        <Image source={{ uri: photo.smallUrl }} blurRadius={failed ? 0 : 8} contentFit="contain" style={StyleSheet.absoluteFill} />
      )}
      {!failed && (
        <Image
          testID={zoom ? 'full photo' : undefined}
          source={{ uri: photo.url }}
          contentFit="contain"
          onLoad={({ source }) => {
            setLoaded(true)
            if (!photo.width && source) onSize({ width: source.width, height: source.height })
          }}
          onError={onFail}
          style={StyleSheet.absoluteFill}
        />
      )}
    </Animated.View>
  )
}

function RoundButton({ icon, label, busy = false, onPress }: { icon: IconName; label: string; busy?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [styles.round, pressed && pressedStyle]}
    >
      {busy ? <ActivityIndicator color={INK} /> : <Icon name={icon} ink={INK} most={1} />}
    </Pressable>
  )
}

/** Hands the photo to the phone's own sheet, where one saves it or sends it on. */
function SaveButton({ address }: { address: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'ready' | 'busy' | 'failed'>('ready')

  async function save() {
    setState('busy')
    try {
      await shareAddress(address)
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  return (
    <View>
      <RoundButton icon="download" label={t('photo.download')} busy={state === 'busy'} onPress={() => void save()} />
      {state === 'failed' && (
        <LiveText size="small" numberOfLines={1} style={styles.saveFailed}>
          {t('photo.downloadFailed')}
        </LiveText>
      )}
    </View>
  )
}

type StepsProps = { index: number; onPick: (index: number) => void }

function Dots({ count, index, onPick }: StepsProps & { count: number }) {
  const { t } = useTranslation()
  const [known] = useState(() => settings.get(PULLED) !== null)
  return (
    <>
      <View accessibilityLabel={t('photo.thumbnails')} style={styles.dots}>
        {Array.from({ length: count }, (_, n) => (
          <Pressable
            key={n}
            accessibilityRole="button"
            accessibilityLabel={t('photo.counter', { n: n + 1, count })}
            accessibilityState={{ selected: n === index }}
            onPress={() => onPick(n)}
            style={styles.dotPlace}
          >
            <View style={[styles.dot, n === index && styles.dotNow]} />
          </Pressable>
        ))}
      </View>
      {!known && (
        <Text size="small" style={styles.hint} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {t('photo.swipeHint')}
        </Text>
      )}
    </>
  )
}

function Thumbnails({ photos, index, onPick }: StepsProps & { photos: Photo[] }) {
  const { t } = useTranslation()
  const list = useRef<FlashListRef<Photo>>(null)
  useEffect(() => {
    void list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true })
  }, [index])
  return (
    <View accessibilityLabel={t('photo.thumbnails')} style={styles.thumbnails}>
      <FlashList
        ref={list}
        horizontal
        data={photos}
        extraData={index}
        initialScrollIndex={index}
        showsHorizontalScrollIndicator={false}
        keyExtractor={(photo, n) => `${n} ${photo.url}`}
        contentContainerStyle={styles.thumbnailsRow}
        renderItem={({ item, index: n }) => (
          <Pressable
            testID="thumbnail"
            accessibilityRole="button"
            accessibilityLabel={t('photo.counter', { n: n + 1, count: photos.length })}
            accessibilityState={{ selected: n === index }}
            onPress={() => onPick(n)}
            style={styles.thumbnailPlace}
          >
            <Image
              source={{ uri: item.smallUrl ?? item.url }}
              contentFit="cover"
              recyclingKey={item.url}
              style={[styles.thumbnail, n === index && styles.thumbnailNow]}
            />
          </Pressable>
        )}
      />
    </View>
  )
}

/** Whose photo it is, and the words that came with it. */
function Foot({ photo, about }: { photo: Photo; about?: PhotoAbout }) {
  const words = [photo.caption || about?.caption, photo.altText].filter((each): each is string => Boolean(each))
  /** The tallest that the words have been: the photo keeps its place from one to the next. */
  const [room, setRoom] = useState(0)
  if (!about && words.length === 0 && room === 0) return null
  const caption = photo.caption || about?.caption
  return (
    <View style={styles.foot}>
      {about && (
        <View style={styles.author}>
          {'actor' in about.avatar ? <ActorAvatar actor={about.avatar.actor} size={36} /> : <Avatar {...about.avatar} size={36} />}
          <View style={styles.authorWords}>
            <Text weight="strong" numberOfLines={2} style={styles.ink}>
              {about.name}
            </Text>
            {about.detail && (
              <Text size="small" style={styles.muted}>
                {about.detail}
              </Text>
            )}
          </View>
        </View>
      )}
      <View style={{ minHeight: room }}>
        {words.length > 0 && (
          <Words
            key={words.join('\n')}
            caption={caption}
            altText={photo.altText}
            onRoom={(height) => setRoom((tallest) => Math.max(tallest, height))}
          />
        )}
      </View>
    </View>
  )
}

const [CAPTION, ALT] = [textSizes.body.lineHeight!, textSizes.small.lineHeight!]

type WordsProps = { caption?: string | null; altText?: string | null; onRoom: (height: number) => void }

/** The caption and what is said of the photo: three lines of each, or all of it when asked. */
function Words({ caption, altText, onRoom }: WordsProps) {
  const { t } = useTranslation()
  const { fontScale } = useWindowDimensions()
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  // With a limit on its lines a text no longer says how many it has: until that is known, it is cut by its box.
  const measured = (lines: number) => lines > LINES && setLong(true)
  const cut = long && !open ? LINES : undefined
  const box = (lineHeight: number) => !long && { maxHeight: lineHeight * fontScale * LINES, overflow: 'hidden' as const }
  const texts = (
    <>
      {caption ? (
        <View style={box(CAPTION)}>
          <Text selectable={open} numberOfLines={cut} onTextLayout={({ nativeEvent }) => measured(nativeEvent.lines.length)} style={styles.ink}>
            {caption}
          </Text>
        </View>
      ) : null}
      {altText ? (
        <View style={box(ALT)}>
          <Text
            size="small"
            selectable={open}
            numberOfLines={cut}
            onTextLayout={({ nativeEvent }) => measured(nativeEvent.lines.length)}
            style={styles.muted}
          >
            {altText}
          </Text>
        </View>
      ) : null}
    </>
  )
  return (
    <View onLayout={({ nativeEvent }) => !open && onRoom(nativeEvent.layout.height)}>
      <View style={styles.words}>{texts}</View>
      {long && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          style={({ pressed }) => [styles.more, pressed && pressedStyle]}
        >
          <Text size="small" weight="strong" style={styles.ink}>
            {t(open ? 'photo.less' : 'photo.more')}
          </Text>
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  row: { flexDirection: 'row' },
  beside: { flex: 1 },
  below: { flexGrow: 0 },
  ground: { ...StyleSheet.absoluteFill, backgroundColor: GROUND },
  ink: { color: INK },
  muted: { color: MUTED },
  bar: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[3], paddingBottom: space[3], zIndex: 1 },
  middle: { flex: 1 },
  counter: { textAlign: 'center', color: INK, fontVariant: ['tabular-nums'] },
  round: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center', borderRadius: TOUCH / 2, backgroundColor: FAINT },
  saveFailed: { position: 'absolute', top: TOUCH + space[1], right: 0, color: INK },
  frame: { flex: 1 },
  place: { position: 'absolute', top: 0, alignItems: 'center', justifyContent: 'center' },
  failure: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'flex-end', gap: space[2], padding: space[4] },
  failureWords: { color: INK, textAlign: 'center' },
  retry: {
    minHeight: TOUCH,
    justifyContent: 'center',
    paddingHorizontal: space[4],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: '#3a3129',
  },
  dots: { flexDirection: 'row', justifyContent: 'center' },
  dotPlace: { minWidth: 24, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: INK, opacity: 0.4 },
  dotNow: { width: 18, opacity: 1 },
  hint: { textAlign: 'center', color: MUTED, paddingBottom: space[2] },
  thumbnails: { height: TOUCH + space[2] },
  thumbnailsRow: { paddingHorizontal: space[3] },
  thumbnailPlace: { height: TOUCH, justifyContent: 'center', paddingHorizontal: 3 },
  thumbnail: { width: 48, height: 36, borderRadius: 6, opacity: 0.6 },
  thumbnailNow: { opacity: 1, borderWidth: 2, borderColor: INK },
  foot: { gap: space[2], paddingHorizontal: space[4], paddingTop: space[2], paddingBottom: space[4] },
  author: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  authorWords: { flex: 1 },
  words: { gap: space[1] },
  more: { minHeight: TOUCH, justifyContent: 'center', alignSelf: 'flex-start' },
})
