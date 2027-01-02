import { useMyProfile } from '@pletyvo/core/myProfile'
import { actorName, isDeletedPersona, serverOf, signedName } from '@pletyvo/core/views'
import type { ActorSummary, WrittenBy } from '@pletyvo/types'
import type { ComponentProps, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, View, type ViewInstance } from 'react-native'
import { Circle, Path, Svg } from 'react-native-svg'
import { openActor } from '../shell/open'
import { useGrowth } from '../theme/growth'
import { radius, space, TOUCH } from '../theme/sizes'
import { useTheme } from '../theme/ThemeProvider'
import { themed } from '../theme/themed'
import { ActorAvatar } from './ActorAvatar'
import { tell } from './ask'
import { pressedStyle } from './Button'
import { Icon } from './Icon'
import { Text } from './Text'

/** Opens someone's page, wherever that is. */
export function useOpenActor() {
  const { profile } = useMyProfile()
  return (actor: ActorSummary) => openActor(actor, profile.handle)
}

/** An avatar that leads to the page. For screen readers the name beside it does. */
export function AuthorAvatar({ actor, size }: { actor: ActorSummary; size?: number }) {
  const openPage = useOpenActor()
  const avatar = <ActorAvatar actor={actor} size={size} />
  if (isDeletedPersona(actor)) return avatar
  return (
    <Pressable
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      onPress={() => openPage(actor)}
      style={({ pressed }) => pressed && pressedStyle}
    >
      {avatar}
    </Pressable>
  )
}

type NameProps = { actor: ActorSummary; size?: ComponentProps<typeof Text>['size']; ref?: Ref<ViewInstance> }

/** The name a post or a comment is signed with: it leads to the page, but for a deleted persona's. */
export function AuthorName({ actor, size, ref }: NameProps) {
  const styles = useStyles()
  const openPage = useOpenActor()
  if (isDeletedPersona(actor)) {
    return (
      <Text ref={ref} size={size} tone="muted" style={styles.deleted}>
        {signedName(actor)}
      </Text>
    )
  }
  return (
    <Pressable
      ref={ref}
      accessibilityRole="link"
      accessibilityLabel={actorName(actor)}
      onPress={() => openPage(actor)}
      hitSlop={{ top: 12, bottom: 11 }}
      style={({ pressed }) => [styles.name, pressed && pressedStyle]}
    >
      <Text size={size} weight="strong" tone="link">
        {actorName(actor)}
      </Text>
    </Pressable>
  )
}

/** A name in the middle of a line, that leads to the page. */
export function NameInLine({ actor }: { actor: ActorSummary }) {
  const openPage = useOpenActor()
  return (
    <Text accessibilityRole="link" weight="strong" tone="link" onPress={() => openPage(actor)}>
      {actorName(actor)}
    </Text>
  )
}

/** "group profile" by a persona's name, "posted as the group" by the group's. */
export function AuthorChip({ actor }: { actor: ActorSummary }) {
  const { t } = useTranslation()
  const styles = useStyles()
  if (actor.type === 'person') return null
  return (
    <View style={styles.chip}>
      <Text size="tiny" weight="strong" tone="link">
        {t(actor.type === 'persona' ? 'post.chipPersona' : 'post.chipGroup')}
      </Text>
    </View>
  )
}

/** The mark by a name that the administrators of its server vouch for. It says so when touched. */
export function VerifiedMark({ actor, size = 15 }: { actor: Pick<ActorSummary, 'verified' | 'handle'>; size?: number }) {
  const { t } = useTranslation()
  const { colors } = useTheme().theme
  const side = Math.round(size * useGrowth())
  if (!actor.verified) return null
  const server = serverOf(actor.handle)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('verified.label')}
      onPress={() => void tell(server ? t('verified.tooltip', { server }) : t('verified.tooltipNoServer'))}
      hitSlop={(TOUCH - side) / 2}
      style={({ pressed }) => pressed && pressedStyle}
    >
      <Svg width={side} height={side} viewBox="0 0 16 16">
        <Circle cx={8} cy={8} r={8} fill={colors.link} />
        <Path
          d="M4.6 8.3l2.3 2.3 4.6-4.9"
          fill="none"
          stroke={colors.surface}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
    </Pressable>
  )
}

/**
 * Who wrote it, for the viewer alone and a few others, the group's moderators:
 * "Author: X" for what the group wrote, "written by X" for a persona.
 */
export function ModeratorsLine({ author, writtenBy }: { author: ActorSummary; writtenBy: WrittenBy | null }) {
  const { t } = useTranslation()
  const styles = useStyles()
  if (writtenBy?.visibleTo !== 'moderators') return null
  return (
    <View style={styles.moderators}>
      <Icon name="lock" size={14} color="text-muted" />
      <Text size="tiny" tone="muted" style={styles.words}>
        {t(author.type === 'group' ? 'post.author' : 'post.writtenBy')} <NameInLine actor={writtenBy.actor} />
        {` · ${t('post.modsOnly')}`}
      </Text>
    </View>
  )
}

const useStyles = themed((color) => ({
  // A long name breaks into lines and leaves room for the marks after it.
  name: { flexShrink: 1 },
  deleted: { fontStyle: 'italic', flexShrink: 1 },
  chip: { paddingVertical: 1, paddingHorizontal: 7, borderRadius: radius.pill, backgroundColor: color.active },
  moderators: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.sm,
    borderCurve: 'continuous',
    backgroundColor: color['surface-muted'],
  },
  words: { flex: 1, marginVertical: space[1] / 2 },
}))
