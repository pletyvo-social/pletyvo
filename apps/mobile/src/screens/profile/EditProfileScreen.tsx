import {
  ACCENT_TOKEN,
  ACCENTS,
  BIRTH_DATE_VISIBILITIES,
  COVER_PATTERNS,
  initialOf,
  LIMITS,
  type MyProfile,
  nameOf,
  OPTIONAL_SECTIONS,
  PROFILE_VISIBILITIES,
  useMyProfile,
  WALL_POLICIES,
  withSection,
} from '@pletyvo/core/myProfile'
import { EARLIEST_BIRTH_DATE, latestBirthDate, type ProfileErrors, useProfileForm } from '@pletyvo/core/useProfileForm'
import { avatarColorOf } from '@pletyvo/core/views'
import type { Accent } from '@pletyvo/types'
import { useLocalSearchParams } from 'expo-router'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pressable, type PressableInstance, type TextInputInstance, type TextInstance, View, type ViewInstance } from 'react-native'
import { phoneFiles } from '../../device/draftFiles'
import { FormPage } from '../../shell/FormPage'
import { radius, space } from '../../theme/sizes'
import { useTheme } from '../../theme/ThemeProvider'
import { themed } from '../../theme/themed'
import { VerifiedMark } from '../../ui/AuthorMarks'
import { Avatar } from '../../ui/Avatar'
import { Button, pressedStyle } from '../../ui/Button'
import { Card, CardTitle } from '../../ui/Card'
import { Chip, Chips } from '../../ui/Chip'
import { Choice, Select } from '../../ui/Choice'
import { LeftToSay } from '../../ui/Counted'
import { DateField } from '../../ui/DateField'
import { onceDrawn } from '../../ui/onceDrawn'
import { useReveal } from '../../ui/PageScroll'
import { spoken } from '../../ui/spoken'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { useAttach } from '../../ui/useAttach'
import { useLead } from '../../ui/useLead'
import { Cover } from './Cover'

/** The names of the scheme's colours. */
const ACCENT_NAME = { sand: 'sand', oak: 'oak', grey_wood: 'greyWood', beige: 'beige' } as const satisfies Record<Accent, string>

type Picture = 'avatar' | 'cover'

/** One's own profile, to change: nothing of it is sent before it is saved. */
export function EditProfileScreen() {
  const { t } = useTranslation()
  const styles = useStyles()
  const { profile } = useMyProfile()
  const form = useProfileForm(phoneFiles)
  const { draft, set, errors, pictureErrors, failure, reading } = form
  const name = useRef<TextInputInstance>(null)
  const links = useRef(new Map<string, TextInputInstance | null>())
  /** The row that was added last: it gets the cursor. */
  const [added, setAdded] = useState(-1)
  const linksTitle = useRef<TextInstance>(null)
  const lead = useLead()

  const pictureOf = (kind: Picture) => {
    const wrong = pictureErrors[kind]
    return {
      onPick: (file: File) => form.pick(kind, file),
      onRemove: () => form.removePicture(kind),
      error: wrong && t(`profileEdit.errors.picture.${wrong}`, { mb: LIMITS.uploadBytes / 1024 / 1024 }),
    }
  }

  return (
    <FormPage
      submit={t('profileEdit.save')}
      changed={form.dirty}
      waiting={reading}
      failure={failure && [failure.message, ...failure.details].join('\n')}
      onSubmit={form.submit}
      firstWrong={() => firstWrong(errors, name.current, links.current)}
    >
      <Card style={styles.card}>
        <CardTitle>{t('profileEdit.appearance')}</CardTitle>
        <Preview draft={draft} profile={profile} />
        <PictureControl
          {...pictureOf('avatar')}
          title={t('profileEdit.avatar')}
          hint={t('profileEdit.avatarHint')}
          has={draft.avatarUrl !== undefined}
          reading={reading}
        />
        <PictureControl
          {...pictureOf('cover')}
          title={t('profileEdit.cover')}
          hint={t('profileEdit.coverHint')}
          has={draft.coverUrl !== undefined}
          reading={reading}
        />
        <Group title={t('profileEdit.coverColor')}>
          <View style={styles.swatches}>
            {ACCENTS.map((accent) => (
              <Swatch key={accent} accent={accent} chosen={draft.accent === accent} onPress={() => set('accent', accent)} />
            ))}
          </View>
        </Group>
        <Group title={t('profile.pattern')} hint={draft.coverUrl && t('profileEdit.patternUnderPhoto')}>
          <Chips>
            {COVER_PATTERNS.map((pattern) => (
              <Chip key={pattern} chosen={draft.coverPattern === pattern} onPress={() => set('coverPattern', pattern)}>
                {t(`profile.patterns.${pattern}`)}
              </Chip>
            ))}
          </Chips>
        </Group>
        <Group title={t('profileEdit.blocks')} hint={t('profileEdit.blocksHint')}>
          <Chips>
            {OPTIONAL_SECTIONS.map((section) => {
              const shown = draft.sections.includes(section)
              return (
                <Chip
                  key={section}
                  role="checkbox"
                  chosen={shown}
                  onPress={() => set('sections', withSection(draft.sections, section, !shown))}
                >
                  {t(`profile.blocks.${section}`)}
                </Chip>
              )
            })}
          </Chips>
        </Group>
      </Card>

      <AboutCard>
        <CardTitle>{t('profileEdit.about')}</CardTitle>
        <TextField
          ref={name}
          label={t('profileEdit.displayName')}
          autoComplete="name"
          textContentType="name"
          maxLength={LIMITS.displayName}
          value={draft.displayName}
          onChangeText={(text) => set('displayName', text)}
          aside={<LeftToSay value={draft.displayName} max={LIMITS.displayName} />}
          error={errors.displayName && t(`profileEdit.errors.${errors.displayName}`)}
        />
        <View style={styles.address}>
          <Text size="small" weight="strong">
            {t('profileEdit.address')}
          </Text>
          <Text selectable>{profile.handle}</Text>
          <Text size="tiny" tone="muted">
            {t('profileEdit.addressHint')}
          </Text>
        </View>
        <TextField
          label={t('profileEdit.summary')}
          multiline
          maxLength={LIMITS.summary}
          value={draft.summary}
          onChangeText={(text) => set('summary', text)}
          placeholder={t('profileEdit.summaryPlaceholder')}
          aside={<LeftToSay value={draft.summary} max={LIMITS.summary} />}
        />
        <TextField
          label={t('profileEdit.location')}
          autoComplete="postal-address-locality"
          textContentType="addressCity"
          maxLength={LIMITS.location}
          value={draft.location}
          onChangeText={(text) => set('location', text)}
          placeholder={t('profileEdit.locationPlaceholder')}
        />
        <TextField
          label={t('profile.blocks.music')}
          multiline
          least={72}
          maxLength={LIMITS.music}
          value={draft.music}
          onChangeText={(text) => set('music', text)}
          placeholder={t('profileEdit.musicPlaceholder')}
          aside={<LeftToSay value={draft.music} max={LIMITS.music} />}
        />
        <TextField
          label={t('profile.blocks.quote')}
          multiline
          least={52}
          maxLength={LIMITS.quote}
          value={draft.quote}
          onChangeText={(text) => set('quote', text)}
          placeholder={t('profileEdit.quotePlaceholder')}
          aside={<LeftToSay value={draft.quote} max={LIMITS.quote} />}
        />
        <DateField
          label={t('profileEdit.birthDate')}
          value={draft.birthDate}
          onChange={(day) => set('birthDate', day)}
          min={EARLIEST_BIRTH_DATE}
          max={latestBirthDate()}
          start="1990-01-01"
          error={errors.birthDate && t(`profileEdit.errors.${errors.birthDate}`)}
        />
        <Select
          label={t('profileEdit.birthDateVisibility')}
          value={draft.birthDateVisibility}
          disabled={!draft.birthDate}
          onChange={(audience) => set('birthDateVisibility', audience)}
          options={BIRTH_DATE_VISIBILITIES.map((value) => ({ value, label: t(`profileEdit.audience.${value}`) }))}
        />
      </AboutCard>

      <Card style={styles.card}>
        <CardTitle ref={linksTitle} count={`${draft.links.length}/${LIMITS.links}`}>
          {t('profileEdit.links')}
        </CardTitle>
        <Text size="small" tone="muted">
          {t('profileEdit.linksHint')}
        </Text>
        {draft.links.map((link, row) => {
          const wrong = errors.links?.[row]
          return (
            // The server gives them no names: which one it is, its place says.
            // eslint-disable-next-line react/no-array-index-key
            <View key={row} style={styles.link}>
              <TextField
                ref={(field) => void links.current.set(`${row} label`, field)}
                label={t('profileEdit.linkLabel')}
                autoFocus={row === added}
                maxLength={LIMITS.linkLabel}
                value={link.label}
                onChangeText={(text) => form.setLink(row, 'label', text)}
                error={wrong?.label && t(`profileEdit.errors.${wrong.label}`)}
              />
              <TextField
                ref={(field) => void links.current.set(`${row} url`, field)}
                label={t('profileEdit.linkUrl')}
                inputMode="url"
                textContentType="URL"
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="https://"
                maxLength={2000}
                value={link.url}
                onChangeText={(text) => form.setLink(row, 'url', text)}
                error={wrong?.url && t(`profileEdit.errors.${wrong.url}`)}
              />
              <Button
                variant="secondary"
                size="sm"
                accessibilityLabel={t('profileEdit.removeLink', { label: link.label || link.url || row + 1 })}
                onPress={() => {
                  form.removeLink(row)
                  // It says how many are left.
                  lead(() => linksTitle.current)
                }}
                style={styles.start}
              >
                {t('profileEdit.remove')}
              </Button>
            </View>
          )
        })}
        {draft.links.length < LIMITS.links && (
          <Button
            variant="secondary"
            size="sm"
            icon="plus"
            onPress={() => {
              setAdded(draft.links.length)
              form.addLink()
            }}
            style={styles.start}
          >
            {t('profileEdit.addLink')}
          </Button>
        )}
      </Card>

      <Card style={styles.card}>
        <CardTitle>{t('profileEdit.privacy')}</CardTitle>
        <Group title={t('profileEdit.profileVisibility')}>
          <Choice
            value={draft.profileVisibility}
            onChange={(visibility) => set('profileVisibility', visibility)}
            options={PROFILE_VISIBILITIES.map((value) => ({
              value,
              label: t(`profileEdit.profileVisibilityOptions.${value}.label`),
              hint: t(`profileEdit.profileVisibilityOptions.${value}.hint`),
            }))}
          />
        </Group>
        <Group title={t('profileEdit.wallPolicy')}>
          <Choice
            value={draft.wallPolicy}
            onChange={(policy) => set('wallPolicy', policy)}
            options={WALL_POLICIES.map((value) => ({
              value,
              label: t(`profileEdit.wallPolicyOptions.${value}.label`),
              hint: t(`profileEdit.wallPolicyOptions.${value}.hint`),
            }))}
          />
        </Group>
      </Card>
    </FormPage>
  )
}

function firstWrong(errors: ProfileErrors, name: TextInputInstance | null, links: Map<string, TextInputInstance | null>) {
  if (errors.displayName) return name
  const [first] = Object.entries(errors.links ?? {})
  return first && links.get(`${first[0]} ${first[1].label ? 'label' : 'url'}`)
}

/** What one says of oneself. "Edit" on one's page opens the form here, past a screen and a half of how the page looks. */
function AboutCard({ children }: { children: ReactNode }) {
  const styles = useStyles()
  const reveal = useReveal()
  const card = useRef<ViewInstance>(null)
  const wanted = useLocalSearchParams()['#'] === 'about'
  const shown = useRef(false)
  useEffect(() => {
    if (!wanted || shown.current) return
    return onceDrawn(() => {
      shown.current = true
      reveal(card.current, 'nearest', false)
    })
  }, [wanted, reveal])
  return (
    <Card ref={card} collapsable={false} style={styles.card}>
      {children}
    </Card>
  )
}

/** A few parts of the form that belong together, under a heading of their own. */
function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const styles = useStyles()
  return (
    <View style={styles.group}>
      <Text size="small" weight="strong" accessibilityRole="header">
        {title}
      </Text>
      {children}
      {hint && (
        <Text size="tiny" tone="muted">
          {hint}
        </Text>
      )}
    </View>
  )
}

/** How the head of one's page will look. A screen reader finds all of it in the fields. */
function Preview({ draft, profile }: { draft: MyProfile; profile: MyProfile }) {
  const styles = useStyles()
  const name = nameOf(draft)
  return (
    <View style={styles.preview} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Cover accent={draft.accent} pattern={draft.coverPattern} photo={draft.coverUrl} height={88} />
      <View style={styles.person}>
        <View style={styles.avatar}>
          <Avatar initial={initialOf(name)} color={avatarColorOf(profile.handle)} src={draft.avatarUrl} size={72} ring={3} />
        </View>
        <View style={styles.names}>
          <View style={styles.name}>
            <Text size="title" weight="bold" style={styles.words}>
              {name}
            </Text>
            <VerifiedMark actor={profile} />
          </View>
          <Text size="small" tone="muted">
            {profile.handle}
          </Text>
        </View>
      </View>
    </View>
  )
}

type PictureControlProps = {
  title: string
  hint: string
  has: boolean
  /** One of the pictures is being made ready. */
  reading: boolean
  error?: string
  onPick: (file: File) => void
  onRemove: () => void
}

function PictureControl({ title, hint, has, reading, error, onPick, onRemove }: PictureControlProps) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { attach, waiting, menu } = useAttach({ label: title, max: 1, videos: false, onFiles: ([file]) => onPick(file) })
  const upload = useRef<PressableInstance>(null)
  const lead = useLead()
  const words = t(has ? 'profileEdit.change' : 'profileEdit.upload')
  return (
    <Group title={title}>
      <Text size="tiny" tone="muted">
        {hint}
      </Text>
      <View style={styles.buttons}>
        <Button
          ref={upload}
          variant="secondary"
          size="sm"
          busy={waiting}
          disabled={reading}
          accessibilityLabel={`${title}: ${words}`}
          onPress={attach}
        >
          {words}
        </Button>
        {has && (
          <Button
            variant="secondary"
            size="sm"
            accessibilityLabel={`${title}: ${t('profileEdit.remove')}`}
            onPress={() => {
              onRemove()
              lead(() => upload.current)
            }}
          >
            {t('profileEdit.remove')}
          </Button>
        )}
      </View>
      {error && (
        <LiveText size="tiny" weight="strong" tone="like">
          {error}
        </LiveText>
      )}
      {menu}
    </Group>
  )
}

function Swatch({ accent, chosen, onPress }: { accent: Accent; chosen: boolean; onPress: () => void }) {
  const { t } = useTranslation()
  const styles = useStyles()
  const { colors } = useTheme().theme
  return (
    <Pressable
      {...spoken('radio', { checked: chosen })}
      accessibilityLabel={t(`colors.${ACCENT_NAME[accent]}`)}
      onPress={onPress}
      style={({ pressed }) => [styles.swatch, pressed && pressedStyle]}
    >
      <View style={[styles.ink, { backgroundColor: colors[ACCENT_TOKEN[accent]] }, chosen && styles.chosen]} />
    </Pressable>
  )
}

const useStyles = themed((color) => ({
  card: { gap: space[4] },
  group: { gap: space[2] },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  start: { alignSelf: 'flex-start' },
  address: { gap: space[1] },
  link: { gap: space[3], paddingBottom: space[4], borderBottomWidth: 1, borderBottomColor: color.border },
  preview: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    borderCurve: 'continuous',
    backgroundColor: color.surface,
  },
  // From the top: words of several lines must not take the picture down with them.
  person: { flexDirection: 'row', alignItems: 'flex-start', gap: space[4], paddingHorizontal: space[4], paddingBottom: space[3] },
  avatar: { marginTop: -32 },
  names: { flex: 1, paddingBottom: space[1] },
  name: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  words: { flexShrink: 1 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  swatch: { width: 46, height: 46, borderRadius: radius.pill, borderWidth: 1, borderColor: color['field-border'] },
  ink: { flex: 1, borderRadius: radius.pill, borderWidth: 3, borderColor: color.surface },
  chosen: { borderColor: color.text },
}))
