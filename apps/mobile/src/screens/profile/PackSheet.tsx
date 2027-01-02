import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { STICKER_LIMITS, whyClosed } from '@pletyvo/core/stickers'
import { usePack } from '@pletyvo/core/usePack'
import { groupPath, personPath } from '@pletyvo/core/views'
import type { Pack, Sticker } from '@pletyvo/types'
import { Image } from 'expo-image'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, type TextInstance, View } from 'react-native'
import { open } from '../../shell/open'
import { useStacked } from '../../theme/growth'
import { radius, space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button, pressedStyle } from '../../ui/Button'
import { Counted } from '../../ui/Counted'
import { Grid } from '../../ui/Grid'
import { LoadState } from '../../ui/LoadState'
import { tellReader } from '../../ui/reader'
import { Row, Rows } from '../../ui/Row'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useLead } from '../../ui/useLead'
import { usePhotoColumns } from './PhotoSquare'

type Asked = {
  /** `/sticker-packs/:id`, or `/stickers/:id` for the pack of a sticker that someone sent. */
  path: string
  /** That sticker: the pack may not open. */
  sticker?: { id: string; picture: ReactNode }
}

/** The sheet with a sticker pack: `show` opens it, and reads the pack each time. */
export function usePackSheet(changed?: () => void) {
  const [asked, setAsked] = useState<Asked | null>(null)
  return { show: setAsked, sheet: asked && <PackSheet {...asked} changed={changed} onGone={() => setAsked(null)} /> }
}

/** What an administrator can take down. */
type Taken = 'sticker' | 'pack'

type Props = Asked & {
  /** The pack was collected, taken out of the collection or taken down. */
  changed?: () => void
  onGone: () => void
}

function PackSheet({ path, sticker, changed, onGone }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const pack = usePack(path, { selected: sticker?.id, changed })
  const { loaded, chosen, busy, error } = pack
  const [isOpen, setOpen] = useState(true)
  /** The page to go to once the sheet has gone: it would open behind it. */
  const next = useRef<string>(undefined)
  const [taking, setTaking] = useState<Taken | null>(null)
  /** What one was about to take down, and didn't. */
  const [spared, setSpared] = useState<Taken | null>(null)
  const [reason, setReason] = useState('')
  const view = loaded.status === 'ready' ? loaded.data : null
  const picture = chosen ? <Picture sticker={chosen} /> : sticker?.picture

  async function collect() {
    const said = view?.inCollection ? 'phone.packs.uncollected' : 'phone.packs.collected'
    if (await pack.collect()) tellReader(t(said))
  }

  function spare() {
    pack.quiet()
    setSpared(taking)
    setTaking(null)
  }

  const failure = error !== '' && (
    <LiveText size="small" weight="strong" tone="like">
      {error}
    </LiveText>
  )
  let foot: ReactNode
  if (taking) {
    foot = (
      <>
        {failure}
        <View style={styles.choices}>
          <Button variant="secondary" disabled={busy} onPress={spare} style={styles.choice}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            busy={busy}
            onPress={() => void pack.takeDown(taking, reason).then((gone) => gone && setOpen(false))}
            style={styles.choice}
          >
            {t('albums.photo.removeConfirm')}
          </Button>
        </View>
      </>
    )
  } else if (view?.available && !view.mine) {
    foot = (
      <>
        {failure}
        <Button variant={view.inCollection ? 'secondary' : 'primary'} busy={busy} onPress={() => void collect()}>
          {t(view.inCollection ? 'stickers.uncollect' : 'stickers.collect')}
        </Button>
      </>
    )
  }

  return (
    <Sheet
      title={taking ? t(taking === 'sticker' ? 'phone.packs.takeSticker' : 'phone.packs.takePack') : view?.name || t('stickers.title')}
      open={isOpen}
      busy={busy && taking !== null}
      onClose={() => setOpen(false)}
      onClosed={() => {
        onGone()
        if (next.current) open(next.current)
      }}
      foot={foot}
    >
      {taking && view ? (
        <Taking pack={view} picture={taking === 'sticker' && picture} reason={reason} onChangeReason={setReason} busy={busy} />
      ) : view ? (
        <Content
          pack={view}
          picked={pack.picked}
          onPick={pack.choose}
          about={
            <Beside picture={picture} hidden={!!chosen?.caption}>
              {chosen?.caption && <Text>{chosen.caption}</Text>}
              {!view.available && <Text>{t(`stickers.${whyClosed(view)}`)}</Text>}
              {(view.available || view.visibility === 'members') && (
                <Button
                  accessibilityRole="link"
                  variant="quiet"
                  size="sm"
                  flush
                  onPress={() => {
                    next.current = view.visibility === 'members' ? groupPath(view.owner) : personPath(view.owner)
                    setOpen(false)
                  }}
                >
                  {`@${view.owner}`}
                </Button>
              )}
            </Beside>
          }
          onEdit={() => {
            next.current = `/stickers/${view.id}/edit`
            setOpen(false)
          }}
          onTake={setTaking}
          spared={spared}
        />
      ) : (
        <>
          {sticker && <Beside picture={sticker.picture} />}
          <LoadState
            failed={loaded.status === 'failed'}
            message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
            onRetry={pack.retry}
          />
        </>
      )}
    </Sheet>
  )
}

type ContentProps = {
  pack: Pack
  picked?: string
  onPick: (id: string) => void
  about: ReactNode
  onEdit: () => void
  onTake: (what: Taken) => void
  spared: Taken | null
}

function Content({ pack, picked, onPick, about, onEdit, onTake, spared }: ContentProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const columns = usePhotoColumns(4, 8)
  const { profile } = useMyProfile()
  const lead = useLead()
  const lines = useRef<Partial<Record<Taken, PressableInstance | null>>>({})
  const lineOf = (what: Taken) => (line: PressableInstance | null) => void (lines.current[what] = line)
  // Back from there, a screen reader goes on from the line that led to it.
  useEffect(() => {
    if (spared) lead(() => lines.current[spared] ?? null)
  }, [spared, lead])
  return (
    <>
      {about}
      {pack.available && (
        <Grid columns={columns} gap={space[1]}>
          {pack.stickers.map(({ id, caption, smallUrl }) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityState={{ selected: id === picked }}
              accessibilityLabel={caption || t('stickers.one')}
              onPress={() => onPick(id)}
              style={({ pressed }) => [styles.sticker, id === picked && styles.picked, pressed && pressedStyle]}
            >
              <Image source={{ uri: smallUrl }} contentFit="contain" style={styles.fill} />
            </Pressable>
          ))}
        </Grid>
      )}
      {(pack.canEdit || profile.admin) && (
        <Rows style={styles.more}>
          {pack.available && pack.canEdit && <Row icon="pencil" label={t('stickers.edit')} onPress={onEdit} />}
          {profile.admin && picked && <Row ref={lineOf('sticker')} icon="trash" label={t('stickers.takeSticker')} onPress={() => onTake('sticker')} />}
          {profile.admin && <Row ref={lineOf('pack')} icon="trash" label={t('stickers.takePack')} onPress={() => onTake('pack')} />}
        </Rows>
      )}
    </>
  )
}

type TakingProps = { pack: Pack; picture: ReactNode; reason: string; onChangeReason: (reason: string) => void; busy: boolean }

/** Before an administrator takes a sticker or a whole pack down: what that does, and why they do it. */
function Taking({ pack, picture, reason, onChangeReason, busy }: TakingProps) {
  const { t } = useTranslation()
  const lead = useLead()
  const words = useRef<TextInstance>(null)
  // The button that asked for it has gone.
  useEffect(() => lead(() => words.current), [lead])
  return (
    <>
      <Beside picture={picture}>
        {pack.name !== '' && <Text weight="strong">{pack.name}</Text>}
        <Text ref={words}>{t('stickers.confirm')}</Text>
      </Beside>
      <TextField
        label={t('phone.packs.reason')}
        aside={<Counted value={reason.length} max={STICKER_LIMITS.reason} />}
        value={reason}
        onChangeText={onChangeReason}
        maxLength={STICKER_LIMITS.reason}
        multiline
        most={150}
        editable={!busy}
      />
    </>
  )
}

/** A sticker, and beside it what there is to say of it: below it, where the text is very large. */
export function Beside({ picture, hidden = false, children }: { picture?: ReactNode; hidden?: boolean; children?: ReactNode }) {
  const styles = useStyles()
  const stacked = useStacked()
  return (
    <View style={[styles.beside, stacked && styles.stacked]}>
      {picture && (
        <View accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
          {picture}
        </View>
      )}
      <View style={[styles.words, stacked && styles.under]}>{children}</View>
    </View>
  )
}

function Picture({ sticker: { smallUrl, caption } }: { sticker: Sticker }) {
  const { t } = useTranslation()
  return (
    <Image
      accessible
      accessibilityRole="image"
      accessibilityLabel={caption || t('stickers.one')}
      source={{ uri: smallUrl }}
      contentFit="contain"
      style={picture}
    />
  )
}

/** How large the sticker is that one looks at, in points. */
export const LOOKED_AT = 96
const picture = { width: LOOKED_AT, height: LOOKED_AT }

const useStyles = themed((color) => ({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  words: { flex: 1, gap: space[1] },
  under: { flex: 0, alignSelf: 'stretch' },
  sticker: { aspectRatio: 1, padding: space[1], borderRadius: radius.sm, borderCurve: 'continuous' },
  picked: { backgroundColor: color.active },
  fill: { flex: 1 },
  more: { marginBottom: 0 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  choice: { flexGrow: 1 },
}))
