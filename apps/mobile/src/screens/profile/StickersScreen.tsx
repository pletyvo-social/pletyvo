import { errorText } from '@pletyvo/api-client/api'
import { type PacksOf, usePacks } from '@pletyvo/core/usePacks'
import { useResource } from '@pletyvo/core/useResource'
import type { GroupView, Pack } from '@pletyvo/types'
import { Stack } from 'expo-router'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { type PressableInstance, type TextInstance, View } from 'react-native'
import { open } from '../../shell/open'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button, IconButton } from '../../ui/Button'
import { Card, CardTitle } from '../../ui/Card'
import { LoadState } from '../../ui/LoadState'
import { Menu, type MenuItem } from '../../ui/Menu'
import { NotThere } from '../../ui/NotThere'
import { tellReader } from '../../ui/reader'
import { Rows } from '../../ui/Row'
import { Screen } from '../../ui/Screen'
import { Sortable } from '../../ui/Sortable'
import { Text } from '../../ui/Text'
import { Toast } from '../../ui/Toast'
import { useGone } from '../../ui/useGone'
import { useLead } from '../../ui/useLead'
import { PackLine } from './PackLine'
import { usePackSheet } from './PackSheet'

/** The sticker packs of a person or a group; one's own, with those one collected, when neither is named. */
export function StickersScreen({ username, group }: PacksOf) {
  const { t } = useTranslation()
  const styles = useStyles()
  const packs = usePacks({ username, group })
  // Only for what the page says and lets do beside the packs: they don't wait for it.
  const about = useResource<GroupView>(group ? `/groups/${encodeURIComponent(group)}` : null)
  const { loaded, own, error } = packs
  const { gone, refresh } = useGone(loaded.status === 'failed' && loaded.error, () =>
    Promise.all([packs.refreshOrThrow(), group && about.refreshOrThrow()]),
  )
  const { show, sheet } = usePackSheet(() => void packs.refresh())
  const mine = !username && !group

  if (gone) return <NotThere>{t(group ? 'group.notFound' : 'profile.notFound')}</NotThere>
  if (loaded.status !== 'ready') {
    return (
      <Screen refresh={refresh}>
        <LoadState
          failed={loaded.status === 'failed'}
          message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
          onRetry={packs.retry}
        />
      </Screen>
    )
  }

  const view = about.loaded.status === 'ready' ? about.loaded.data : null
  const { membership } = view ?? {}
  const makes = mine || (membership?.status === 'active' && membership.role !== 'member')
  const whose = view?.name ?? (username && `@${username.replace(/^@/, '')}`)
  const openPack = ({ id }: Pack) => show({ path: `/sticker-packs/${id}` })
  return (
    <View style={styles.page}>
      {whose && <Stack.Screen options={{ title: whose }} />}
      <Screen refresh={refresh}>
        <Card>
          <View style={styles.head}>
            <CardTitle count={own.length}>{t(group ? 'stickers.group' : mine ? 'stickers.mine' : 'stickers.title')}</CardTitle>
            {makes && (
              <Button variant="quiet" size="sm" flush onPress={() => open(group ? `/g/${group}/stickers/new` : '/me/stickers/new')}>
                {t('stickers.new')}
              </Button>
            )}
          </View>
          {group && (
            <Text size="small" tone="muted">
              {t('stickers.members')}
            </Text>
          )}
          {own.length === 0 ? (
            <Text tone="muted">{t('stickers.empty')}</Text>
          ) : (
            <Rows>
              {own.map((pack) => (
                <PackLine key={pack.id} pack={pack} onOpen={() => openPack(pack)}>
                  {pack.canEdit && (
                    <IconButton
                      icon="pencil"
                      size={20}
                      color="text-muted"
                      edge="end"
                      label={`${t('stickers.edit')}: ${pack.name}`}
                      onPress={() => open(`/stickers/${pack.id}/edit`)}
                    />
                  )}
                </PackLine>
              ))}
            </Rows>
          )}
        </Card>
        {mine && <Collection packs={packs} onOpen={openPack} />}
      </Screen>
      {error !== '' && <Toast onClose={packs.quiet}>{error}</Toast>}
      {sheet}
    </View>
  )
}

/** The packs that one collected, in the order that one gives them: they are picked from in it. */
function Collection({ packs: { collection, leaving, order, uncollect }, onOpen }: { packs: ReturnType<typeof usePacks>; onOpen: (pack: Pack) => void }) {
  const { t } = useTranslation()
  const lead = useLead()
  const title = useRef<TextInstance>(null)
  const menus = useRef(new Map<string, PressableInstance>())

  function put(pack: Pack, from: number, to: number) {
    void order(from, to)
    tellReader(`${pack.available ? pack.name : t('stickers.locked')}, ${to + 1} / ${collection.length}`)
  }

  /** A screen reader was at its menu: it goes on from the one that takes its place. */
  async function letGo(pack: Pack, at: number) {
    const next = collection[at + 1] ?? collection[at - 1]
    if (!(await uncollect(pack))) return
    lead(() => (next && menus.current.get(next.id)) ?? title.current, t('phone.packs.uncollected'))
  }

  const choices = (pack: Pack, at: number): MenuItem[] => [
    ...(at > 0 ? [{ id: 'earlier', label: t('stickers.earlier'), icon: 'chevronLeft' as const, onSelect: () => put(pack, at, at - 1) }] : []),
    ...(at < collection.length - 1
      ? [{ id: 'later', label: t('stickers.later'), icon: 'chevronRight' as const, onSelect: () => put(pack, at, at + 1) }]
      : []),
    { id: 'uncollect', label: t('stickers.uncollect'), icon: 'trash', onSelect: () => void letGo(pack, at) },
  ]

  return (
    <Card>
      <CardTitle ref={title}>{t('stickers.collection')}</CardTitle>
      {collection.length > 1 && (
        <Text size="small" tone="muted">
          {t('phone.packs.order')}
        </Text>
      )}
      {collection.length === 0 ? (
        <Text tone="muted">{t('stickers.hint')}</Text>
      ) : (
        <Rows>
          <Sortable
            items={collection}
            keyOf={({ id }) => id}
            gap={0}
            disabled={leaving !== null}
            onMove={(from, to) => void order(from, to)}
            draw={(pack, at, held) => (
              <PackLine pack={pack} onOpen={() => onOpen(pack)}>
                <Menu
                  ref={held ? undefined : (button) => void (button ? menus.current.set(pack.id, button) : menus.current.delete(pack.id))}
                  label={pack.available ? t('phone.packs.actionsOf', { name: pack.name }) : t('phone.packs.actions')}
                  items={choices(pack, at)}
                  edge="end"
                  disabled={leaving !== null}
                />
              </PackLine>
            )}
          />
        </Rows>
      )}
    </Card>
  )
}

const useStyles = themed((color) => ({
  page: { flex: 1, backgroundColor: color.bg },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space[3] },
}))
