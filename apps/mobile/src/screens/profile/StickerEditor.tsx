import { errorText } from '@pletyvo/api-client/api'
import { PACK_VISIBILITIES, STICKER_LIMITS } from '@pletyvo/core/stickers'
import { type PackFormOf, type PackItem, usePackForm } from '@pletyvo/core/usePackForm'
import { useResource } from '@pletyvo/core/useResource'
import type { Pack, Packs } from '@pletyvo/types'
import { Image } from 'expo-image'
import { type Ref, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, Pressable, type PressableInstance, View, type ViewInstance } from 'react-native'
import { type PhoneFile, letGoOf } from '../../device/files'
import { FormPage, useEndForm } from '../../shell/FormPage'
import { useColumns } from '../../theme/growth'
import { radius, space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { ask } from '../../ui/ask'
import { Button, pressedStyle } from '../../ui/Button'
import { Card, CardTitle } from '../../ui/Card'
import { Select } from '../../ui/Choice'
import { LeftToSay } from '../../ui/Counted'
import { Icon } from '../../ui/Icon'
import { LoadState } from '../../ui/LoadState'
import { Notice } from '../../ui/Notice'
import { NotThere } from '../../ui/NotThere'
import { onceDrawn } from '../../ui/onceDrawn'
import { useReveal } from '../../ui/PageScroll'
import { tellReader } from '../../ui/reader'
import { Screen } from '../../ui/Screen'
import { Sortable } from '../../ui/Sortable'
import { spoken } from '../../ui/spoken'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useAttach } from '../../ui/useAttach'
import { useGone } from '../../ui/useGone'
import { useLead } from '../../ui/useLead'
import { usePhotoColumns } from './PhotoSquare'
import { StickerSheet } from './StickerSheet'

/** The form of a sticker pack: the one with this `id`, or a new one, of one's own or of this `group`. */
export function StickerEditor({ id, group }: { id?: string; group?: string }) {
  const { t } = useTranslation()
  // How many stickers a pack holds is the same for each.
  const mine = useResource<Packs>('/sticker-packs/mine')
  const pack = useResource<Pack>(id ? `/sticker-packs/${encodeURIComponent(id)}` : null)
  const found = pack.loaded.status === 'ready' ? pack.loaded.data : undefined
  const failed = [pack.loaded, mine.loaded].find((loaded) => loaded.status === 'failed')
  const { gone, refresh } = useGone(pack.loaded.status === 'failed' && pack.loaded.error, () =>
    Promise.all([mine.refreshOrThrow(), id && pack.refreshOrThrow()]),
  )

  if (gone || found?.canEdit === false) return <NotThere>{t('stickers.locked')}</NotThere>
  if (mine.loaded.status !== 'ready' || (id && !found)) {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={!!failed}
          message={failed && errorText(failed.error)}
          onRetry={() => {
            mine.retry()
            if (id) pack.retry()
          }}
        />
      </Screen>
    )
  }
  return <PackForm pack={found} group={group ?? (found?.visibility === 'members' ? found.owner : undefined)} limit={mine.loaded.data.limit} />
}

const keyOf = ({ id, mediaId }: PackItem) => id ?? mediaId ?? ''

function PackForm({ pack, group, limit }: PackFormOf) {
  const { t } = useTranslation()
  const form = usePackForm({ pack, group, limit })
  const { items, busy, progress, error, notAdded } = form
  const columns = Math.max(useColumns(usePhotoColumns(4, 8)), 2)
  const { attach, waiting, menu } = useAttach({
    label: t('stickers.add'),
    max: form.room,
    types: STICKER_LIMITS.types,
    onFiles: (files) => void form.add(files).finally(() => files.forEach((file) => letGoOf((file as File & PhoneFile).uri))),
  })

  const lead = useLead()
  const adding = useRef<PressableInstance>(null)
  const tiles = useRef(new Map<string, PressableInstance>())
  /** The sticker that the sheet shows: it stays that one wherever it goes. */
  const [shown, setShown] = useState('')
  const [looking, setLooking] = useState(false)

  // They come without a press: a screen reader hears how many there are now.
  const had = useRef(items.length)
  useEffect(() => {
    if (items.length > had.current) tellReader(`${t('stickers.title')}: ${items.length}`)
    had.current = items.length
  }, [items.length, t])

  /** It goes at once, and what one was at with it: a screen reader goes on from the next one. */
  function remove(at: number) {
    const next = items[at + 1] ?? items[at - 1]
    form.remove(items[at])
    lead(() => (next && tiles.current.get(keyOf(next))) ?? adding.current)
  }

  const captioned = items.some(({ caption }) => caption)
  const waits = progress === t('stickers.wait')
  return (
    <>
      <FormPage
        submit={t('stickers.save')}
        changed={form.changed || busy || waiting}
        waiting={!form.canSave || waiting}
        failure={notAdded === 0 && error ? error : undefined}
        onSubmit={form.save}
      >
        <Card>
          <TextField
            label={t('stickers.name')}
            aside={<LeftToSay value={form.name} max={STICKER_LIMITS.name} />}
            value={form.name}
            onChangeText={form.setName}
            maxLength={STICKER_LIMITS.name}
            returnKeyType="done"
          />
          {group ? (
            <Text size="small" tone="muted">
              {t('stickers.members')}
            </Text>
          ) : (
            <Select
              label={t('stickers.visibility')}
              value={form.visibility}
              options={PACK_VISIBILITIES.map((value) => ({ value, label: t(`stickers.${value}`) }))}
              onChange={form.setVisibility}
            />
          )}
        </Card>
        <Card>
          <CardTitle count={limit ? `${items.length} / ${limit}` : items.length}>{t('stickers.title')}</CardTitle>
          <Text size="small" tone="muted">
            {[t('stickers.files'), items.length > 1 && t('stickers.cover')].filter(Boolean).join(' ')}
          </Text>
          <Sortable
            items={items}
            keyOf={keyOf}
            columns={columns}
            gap={space[2]}
            onMove={form.move}
            draw={(item, at, held) => (
              <StickerTile
                ref={held ? undefined : (tile) => void (tile ? tiles.current.set(keyOf(item), tile) : tiles.current.delete(keyOf(item)))}
                item={item}
                captioned={captioned}
                place={`${at + 1} / ${items.length}`}
                onPress={() => {
                  setShown(keyOf(item))
                  setLooking(true)
                }}
              />
            )}
            last={
              !form.full && (
                <AddTile ref={adding} busy={waiting || progress !== ''} step={waits ? '' : progress} disabled={waiting || busy} onPress={attach} />
              )
            }
          />
          {waits && <LiveText size="small">{progress}</LiveText>}
          {form.full && (
            <Text size="small" tone="muted">
              {t('stickers.full')}
            </Text>
          )}
          {notAdded > 0 && <NotAdded number={notAdded} reason={error} />}
        </Card>
        {pack && <DeletePack name={pack.name} busy={busy} run={form.deletePack} />}
      </FormPage>
      {menu}
      <StickerSheet
        items={items}
        at={items.findIndex((item) => keyOf(item) === shown)}
        open={looking}
        onClose={() => setLooking(false)}
        onShow={(at) => setShown(keyOf(items[at]))}
        onCaption={form.caption}
        onMove={form.move}
        onRemove={remove}
      />
    </>
  )
}

type StickerTileProps = {
  item: PackItem
  /** Some sticker has a caption: then all have a line for it, and are of the same height. */
  captioned: boolean
  /** "2 / 7", for a screen reader. */
  place: string
  onPress: () => void
  ref?: Ref<PressableInstance>
}

/** A sticker of the form with its caption, which opens it. */
function StickerTile({ item: { src, caption }, captioned, place, onPress, ref }: StickerTileProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={`${caption.trim() || t('stickers.one')}, ${place}`}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && pressedStyle]}
    >
      <Image source={{ uri: src }} contentFit="contain" style={styles.picture} />
      {captioned && (
        <Text size="tiny" tone="muted" numberOfLines={1} style={styles.caption}>
          {caption || ' '}
        </Text>
      )}
    </Pressable>
  )
}

type AddTileProps = {
  /** Stickers are on their way. */
  busy: boolean
  /** Which one of how many. */
  step: string
  disabled: boolean
  onPress: () => void
  ref: Ref<PressableInstance>
}

function AddTile({ busy, step, disabled, onPress, ref }: AddTileProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  return (
    <Pressable
      ref={ref}
      {...spoken('button', { disabled, busy })}
      accessibilityLabel={[t('stickers.add'), step].filter(Boolean).join(', ')}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.add, pressed && pressedStyle]}
    >
      {busy ? <ActivityIndicator size="small" color={colors.link} /> : <Icon name="plus" size={22} color="link" />}
      {(!busy || step !== '') && (
        <Text size="tiny" weight="strong" tone="link" numberOfLines={1} style={styles.number}>
          {busy ? step : t('stickers.add')}
        </Text>
      )}
    </Pressable>
  )
}

/** Why files that one picked are not among the stickers: below them, where they would have come, and in view. */
function NotAdded({ number, reason }: { number: number; reason: string }) {
  const { t } = useTranslation()
  const reveal = useReveal()
  const words = useRef<ViewInstance>(null)
  useEffect(() => onceDrawn(() => reveal(words.current)), [reveal])
  return (
    <View ref={words} collapsable={false} testID="not added">
      <Notice error title={t('phone.packs.notAdded', { number })}>
        {reason}
      </Notice>
    </View>
  )
}

/** At the end of the form, away from what one saves with. */
function DeletePack({ name, busy, run }: { name: string; busy: boolean; run: () => Promise<boolean> }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const end = useEndForm()

  async function deleteIt() {
    const question = { title: t('phone.packs.deleteTitle', { name }), body: t('phone.packs.deleteBody') }
    if (!(await ask({ ...question, confirm: t('albums.dialog.deleteConfirm') }))) return
    if (await run()) end()
  }

  return (
    <View style={styles.end}>
      <Button variant="secondary" icon="trash" disabled={busy} onPress={() => void deleteIt()}>
        {t('stickers.delete')}
      </Button>
    </View>
  )
}

const useStyles = themed((color) => ({
  tile: { gap: 2 },
  picture: { aspectRatio: 1 },
  caption: { textAlign: 'center' },
  add: {
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: color['field-border'],
    borderRadius: radius.sm,
    borderCurve: 'continuous',
  },
  number: { fontVariant: ['tabular-nums'] },
  end: { paddingTop: space[2], paddingHorizontal: space[4] },
}))
