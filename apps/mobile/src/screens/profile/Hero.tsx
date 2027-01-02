import { initialOf } from '@pletyvo/core/myProfile'
import { birthdayOf } from '@pletyvo/core/profilePage'
import { actorName, avatarColorOf, personPath, serverOf } from '@pletyvo/core/views'
import type { ProfileView } from '@pletyvo/types'
import type { ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Pressable, View } from 'react-native'
import { open } from '../../shell/open'
import { space, TOUCH } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { VerifiedMark } from '../../ui/AuthorMarks'
import { Avatar } from '../../ui/Avatar'
import { pressedStyle } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { OutLink } from '../../ui/OutLink'
import { LiveText, Text } from '../../ui/Text'
import { PhotoButton } from '../posts/PhotoButton'
import type { PhotoAbout } from '../posts/viewing'
import { Cover } from './Cover'

/** The person's name, with the mark that it is really them, and their address. */
export function Names({ view }: { view: ProfileView }) {
  const styles = useStyles()
  return (
    <View style={styles.names}>
      <View style={styles.name}>
        <Text size="heading" weight="bold" accessibilityRole="header" style={styles.words}>
          {actorName(view)}
        </Text>
        <VerifiedMark actor={view} size={18} />
      </View>
      <Text size="small" tone="muted" selectable>
        {view.handle}
      </Text>
    </View>
  )
}

type Props = {
  view: ProfileView
  /** Where all their photos are. */
  photosAt: string
  /** They are on another server. */
  remote: boolean
  /** Who sees the page, in words: on one's own. */
  seenBy?: string
  /** What can be done here. */
  buttons: ReactNode
}

/** The head of a person's page: how they show themselves, and what they have. */
export function Hero({ view, photosAt, remote, seenBy, buttons }: Props) {
  const { t, i18n } = useTranslation()
  const styles = useStyles()
  const name = actorName(view)
  const { accent, coverPattern, avatar, cover } = view.appearance
  const { counts, isOwner } = view
  const letter = { initial: initialOf(name), color: avatarColorOf(view.handle) }
  const about: PhotoAbout = { name, detail: view.handle, avatar: { ...letter, src: avatar?.smallUrl } }
  const birthday = birthdayOf(view, i18n.resolvedLanguage ?? 'en')

  return (
    <Card padded={false} style={styles.hero}>
      <PhotoButton image={cover} label={t('photo.openCover')} about={about}>
        <Cover accent={accent} pattern={coverPattern} photo={cover?.url} height={96} />
      </PhotoButton>
      <View style={styles.identity}>
        <PhotoButton image={avatar} label={t('photo.openAvatar', { name })} about={about} style={styles.avatar}>
          <Avatar {...letter} src={avatar?.url} size={84} ring={3} />
        </PhotoButton>
        <Names view={view} />
        {view.summary && <Text selectable>{view.summary}</Text>}
        {buttons}
      </View>
      {view.unreachable ? (
        <View style={styles.stats}>
          <LiveText size="small" tone="muted">
            {t('profile.unreachable', { server: serverOf(view.handle) })}
          </LiveText>
        </View>
      ) : (
        <View style={styles.stats}>
          <Stat count={counts.friends} words={t('profile.friends', { count: counts.friends })} to={isOwner ? '/friends' : undefined} />
          <Stat count={counts.groups} words={t('profile.groups', { count: counts.groups })} />
          {(isOwner || (!remote && !!counts.stickerPacks)) && (
            <Stat
              count={counts.stickerPacks ?? 0}
              words={t('stickers.packs', { count: counts.stickerPacks ?? 0 })}
              to={isOwner ? '/me/stickers' : `${personPath(view.username)}/stickers`}
            />
          )}
          <Stat count={counts.photos} words={t('profile.photos', { count: counts.photos })} to={photosAt} />
          {view.location && (
            <Text size="small" tone="muted">
              {t('profile.city', { city: view.location })}
            </Text>
          )}
          {birthday && (
            <Text size="small" tone="muted">
              {t('profile.birthday', { date: birthday })}
            </Text>
          )}
          {view.links.map((link) => (
            <OutLink key={link.url} words={link.label} href={link.url} />
          ))}
          {seenBy && (
            <Text size="small" tone="muted">
              <Trans i18nKey="profile.visibleTo" values={{ who: seenBy }} components={{ b: <Text weight="strong" tone="text" /> }} />
            </Text>
          )}
        </View>
      )}
    </Card>
  )
}

/** "86 friends": a link where there is more to see. */
function Stat({ count, words, to }: { count: number; words: string; to?: string }) {
  const line = (
    <Text size="small" tone={to ? 'link' : 'muted'}>
      <Text size="title" weight="bold" tone={to ? 'link' : 'text'}>
        {count}
      </Text>{' '}
      {words}
    </Text>
  )
  if (!to) return line
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${count} ${words}`}
      onPress={() => open(to)}
      hitSlop={(TOUCH - STAT) / 2}
      style={({ pressed }) => pressed && pressedStyle}
    >
      {line}
    </Pressable>
  )
}

/** How high a line of them is. */
const STAT = 23

const useStyles = themed((color) => ({
  // It begins right under the system's bar.
  hero: { borderTopWidth: 0 },
  identity: { gap: space[2], paddingHorizontal: space[4], paddingBottom: 14 },
  // Over the cover, by half.
  avatar: { alignSelf: 'flex-start', marginTop: -42 },
  names: { gap: 2 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  words: { flexShrink: 1 },
  stats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 18,
    rowGap: space[2],
    paddingVertical: space[3],
    paddingHorizontal: space[4],
    borderTopWidth: 1,
    borderTopColor: color.border,
  },
}))
