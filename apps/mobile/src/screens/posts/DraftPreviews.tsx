import type { DraftImage, FormFiles } from '@pletyvo/core/drafts/draftFiles'
import type { VideoThumbnail } from 'expo-video'
import { Image } from 'expo-image'
import { type Ref, type RefObject, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, StyleSheet, View } from 'react-native'
import { stillOf } from '../../device/draftFiles'
import { IN_MARK, useGrowth } from '../../theme/growth'
import { radius, space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { pressedStyle } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { spoken } from '../../ui/spoken'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useLead } from '../../ui/useLead'
import type { Writing } from '../../ui/WriteField'

/** The server keeps no more of a description. */
const ALT_LIMIT = 1500

type Previewed = { image: DraftImage; n: number; files: FormFiles }

/** The buttons on each of them. */
type Buttons = { remove?: PressableInstance | null; describe?: PressableInstance | null }

type Props = {
  files: FormFiles
  /** Where a screen reader goes on once none of them is left. */
  field: RefObject<Writing | null>
}

/** What was picked for a post or a comment. Each can be taken out, and described for those who can't see it. */
export function DraftPreviews({ files, field }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { images, altFor } = files
  const described = images.find((image) => image.id === altFor)
  const buttons = useRef(new Map<string, Buttons>())
  const button = (id: string, which: keyof Buttons) => (it: PressableInstance | null) => {
    buttons.current.set(id, { ...buttons.current.get(id), [which]: it })
  }
  const lead = useLead()
  const leadTo = (id: string, which: keyof Buttons) => lead(() => buttons.current.get(id)?.[which])

  // The button they were picked with may have moved, or gone.
  const shown = useRef(images)
  useEffect(() => {
    const first = images.find(({ id }) => !shown.current.some((image) => image.id === id))
    shown.current = images
    if (first) lead(() => buttons.current.get(first.id)?.describe)
  }, [images, lead])

  function remove(image: DraftImage) {
    const at = images.indexOf(image)
    const next = images[at + 1] ?? images[at - 1]
    files.remove(image)
    if (next) leadTo(next.id, 'remove')
    else field.current?.leadReader()
  }

  const whyFailed = [...new Set(images.flatMap(({ upload }) => upload?.error ?? []))].join(' ')

  return (
    <>
      {images.length > 0 && (
        <View
          accessibilityLabel={t(files.kind === 'post' ? 'composer.attached' : 'comments.attached', { count: images.length })}
          style={styles.previews}
        >
          {images.map((image, index) => (
            <Preview
              key={image.id}
              image={image}
              n={index + 1}
              files={files}
              onRemove={() => remove(image)}
              removeRef={button(image.id, 'remove')}
              describeRef={button(image.id, 'describe')}
            />
          ))}
        </View>
      )}
      {files.converting && (
        <LiveText size="small" tone="muted">
          {t('composer.preparing')}
        </LiveText>
      )}
      {whyFailed !== '' && (
        <LiveText size="small" weight="strong" tone="like">
          {whyFailed}
        </LiveText>
      )}
      {described && (
        <Description
          key={described.id}
          image={described}
          n={images.indexOf(described) + 1}
          files={files}
          onDone={() => {
            files.setAltFor(null)
            leadTo(described.id, 'describe')
          }}
        />
      )}
    </>
  )
}

/** The words for those who can't see it. */
function Description({ image, n, files, onDone }: Previewed & { onDone: () => void }) {
  const { t } = useTranslation()
  return (
    <TextField
      label={t(image.video ? 'composer.altLabelVideo' : 'composer.altLabel', { n })}
      placeholder={t(image.video ? 'composer.altPlaceholderVideo' : 'composer.altPlaceholder')}
      value={image.altText}
      onChangeText={files.setAlt}
      editable={!files.locked}
      maxLength={ALT_LIMIT}
      autoFocus
      multiline
      // Two lines, as its hint has: the button that sends is in view under it, without more room than any field gets.
      least={60}
      // One paragraph: the key that would begin another says that it is done.
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      onSubmitEditing={onDone}
    />
  )
}

const SIDE = 96

type PreviewProps = Previewed & { onRemove: () => void; removeRef: Ref<PressableInstance>; describeRef: Ref<PressableInstance> }

function Preview({ image, n, files, onRemove, removeRef, describeRef }: PreviewProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const side = SIDE * useGrowth()
  const { video, upload, url, file } = image
  const described = image.altText.trim()
  const open = files.altFor === image.id
  const name = described || t(video ? 'composer.videoN' : 'composer.imageN', { n })

  return (
    <View style={[styles.preview, { width: side, height: side }, open && styles.open]}>
      {video ? <Still address={url} name={name} /> : <Image source={{ uri: url }} {...pictureOf(name)} />}
      {video && (
        <View style={styles.duration}>
          {video.duration ? (
            <Text size="tiny" weight="strong" maxFontSizeMultiplier={IN_MARK} style={styles.time}>
              {video.duration}
            </Text>
          ) : (
            <Icon name="play" size={14} ink="#fff" />
          )}
        </View>
      )}
      {upload && !upload.path && !upload.error && (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={t('composer.uploadOf', { name: file.name })}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(upload.part * 100) }}
          style={styles.track}
        >
          <View style={[styles.gone, { width: `${upload.part * 100}%` }]} />
        </View>
      )}
      {upload?.error && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('composer.retryUpload')}: ${file.name}`}
          disabled={files.locked}
          onPress={() => files.retry(image)}
          style={({ pressed }) => [styles.failed, pressed && pressedStyle]}
        >
          <View style={styles.again}>
            <Text size="tiny" weight="strong" maxFontSizeMultiplier={IN_MARK}>
              {t('composer.retryUpload')}
            </Text>
          </View>
        </Pressable>
      )}
      <Pressable
        ref={removeRef}
        accessibilityRole="button"
        accessibilityLabel={t(video ? 'composer.removeVideo' : 'composer.removeImage', { n })}
        disabled={files.locked}
        onPress={onRemove}
        style={({ pressed }) => [styles.corner, styles.remove, pressed && pressedStyle]}
      >
        <View style={[styles.mark, styles.cross]}>
          <Icon name="close" size={16} />
        </View>
      </Pressable>
      <Pressable
        ref={describeRef}
        {...spoken('button', { expanded: open, disabled: files.locked })}
        accessibilityLabel={t(video ? 'composer.describeVideo' : 'composer.describeImage', { n })}
        disabled={files.locked}
        onPress={() => files.setAltFor(open ? null : image.id)}
        style={({ pressed }) => [styles.corner, styles.alt, pressed && pressedStyle]}
      >
        <View style={[styles.mark, styles.altMark, described !== '' && styles.done]}>
          <Text size="tiny" weight="bold" maxFontSizeMultiplier={IN_MARK}>
            {t('composer.alt')}
          </Text>
        </View>
      </Pressable>
    </View>
  )
}

const pictureOf = (name: string) =>
  ({
    accessible: true,
    accessibilityRole: 'image',
    accessibilityLabel: name,
    contentFit: 'cover',
    style: StyleSheet.absoluteFill,
  }) as const

/** The first picture of a video, where the phone can read it. */
function Still({ address, name }: { address: string; name: string }) {
  const [still, setStill] = useState<VideoThumbnail | null>(null)
  useEffect(() => {
    let live = true
    void stillOf(address).then((found) => live && setStill(found))
    return () => {
      live = false
    }
  }, [address])
  return <Image source={still} {...pictureOf(name)} />
}

const useStyles = themed((color) => ({
  previews: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  preview: { overflow: 'hidden', borderRadius: radius.sm, borderCurve: 'continuous', backgroundColor: color.active },
  open: { outlineWidth: 2, outlineOffset: 1, outlineColor: color.focus },
  // White on black, whatever the scheme: it is on the picture itself.
  duration: {
    position: 'absolute',
    right: space[1],
    bottom: space[1],
    paddingVertical: 1,
    paddingHorizontal: 5,
    borderRadius: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
  },
  time: { color: '#fff', fontVariant: ['tabular-nums'] },
  track: { position: 'absolute', top: 0, left: 0, right: 0, height: 5, backgroundColor: color.surface },
  gone: { height: '100%', backgroundColor: color.link },
  failed: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  again: { paddingVertical: 6, paddingHorizontal: space[2], borderRadius: radius.sm, borderWidth: 2, borderColor: color.like, backgroundColor: color.surface },
  corner: { position: 'absolute', minWidth: TOUCH, minHeight: TOUCH, padding: space[1] },
  remove: { top: 0, right: 0, alignItems: 'flex-end' },
  alt: { left: 0, bottom: 0, justifyContent: 'flex-end', alignItems: 'flex-start' },
  mark: { borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  cross: { padding: 5, borderRadius: radius.pill },
  altMark: { paddingVertical: 4, paddingHorizontal: 6, borderRadius: radius.sm },
  done: { backgroundColor: color.badge },
}))
