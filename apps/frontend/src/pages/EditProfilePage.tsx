import { ApiError } from '@pletyvo/api-client/api'
import {
  ACCENT_TOKEN,
  ACCENTS,
  BIRTH_DATE_VISIBILITIES,
  COVER_PATTERNS,
  IMAGE_TYPES,
  initialOf,
  isWebUrl,
  nameOf,
  LIMITS,
  OPTIONAL_SECTIONS,
  PROFILE_VISIBILITIES,
  useMyProfile,
  WALL_POLICIES,
  withSection,
  type MyProfile,
  type PictureFiles,
} from '@pletyvo/core/myProfile'
import { usePicturePick } from '@pletyvo/core/usePicturePick'
import { avatarColorOf, serverOf } from '@pletyvo/core/views'
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { TextAreaField } from '../components/TextAreaField'
import { TextField } from '../components/TextField'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { browserFiles } from '../lib/draftImages'
import { PICTURE_ACCEPT } from '../lib/heic'
import page from './Page.module.css'
import profileStyles from './ProfilePage.module.css'
import styles from './EditProfilePage.module.css'


/** Swatch labels reuse the palette's colour names. */
const ACCENT_NAME = { sand: 'sand', oak: 'oak', grey_wood: 'greyWood', beige: 'beige' } as const

type Picture = 'avatar' | 'cover'
type PictureError = 'type' | 'size' | 'broken'
/** Keys under profileEdit.errors, translated at render time so they follow the language. */
type Errors = {
  displayName?: 'nameRequired'
  birthDate?: 'birthDate'
  links?: Record<number, { label?: 'linkLabel'; url?: 'linkUrl' }>
}

/** Today in UTC, `YYYY-MM-DD`, as the backend checks a birthday. */
const today = () => new Date().toISOString().slice(0, 10)
const EARLIEST_BIRTH_DATE = '1900-01-01'

export function EditProfilePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const { profile, save } = useMyProfile()
  const [draft, setDraft] = useState<MyProfile>(profile)
  const [errors, setErrors] = useState<Errors>({})
  const [pictureErrors, setPictureErrors] = useState<Partial<Record<Picture, PictureError>>>({})
  const [saving, setSaving] = useState(false)
  const heic = usePicturePick<Picture>(browserFiles)
  const [saveError, setSaveError] = useState<{ message: string; details: string[] }>()
  // The picked files, uploaded on save; the draft holds only their previews.
  const files = useRef<PictureFiles>({})
  // Object URLs made for those previews, revoked once replaced, removed or left.
  // The saved profile shows the server's copies, so none outlives the editor.
  const previews = useRef(new Set<string>())
  const ids = { birthVis: useId(), avatarHint: useId(), coverHint: useId() }
  const avatarInput = useRef<HTMLInputElement>(null)
  const coverInput = useRef<HTMLInputElement>(null)

  const dirty = JSON.stringify(draft) !== JSON.stringify(profile)

  useEffect(() => {
    const urls = previews.current
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
    }
  }, [])

  // "Appearance" on the profile page links straight to that card.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash])

  function set<K extends keyof MyProfile>(key: K, value: MyProfile[K]) {
    setDraft((d) => ({ ...d, [key]: value }))
  }

  function dropPreview(url: string | undefined) {
    if (url && previews.current.delete(url)) URL.revokeObjectURL(url)
  }

  function pickPicture(kind: Picture, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // choosing the same file again still fires change
    if (file) heic.read(kind, file, (ready) => takePicture(kind, ready))
  }

  function takePicture(kind: Picture, file: File | null) {
    if (!file) return setPictureErrors((p) => ({ ...p, [kind]: 'broken' }))
    const error: PictureError | undefined = !IMAGE_TYPES.includes(file.type)
      ? 'type'
      : file.size > LIMITS.uploadBytes
        ? 'size'
        : undefined
    setPictureErrors((p) => ({ ...p, [kind]: error }))
    if (error) return
    files.current[kind] = file
    const key = kind === 'avatar' ? 'avatarUrl' : 'coverUrl'
    dropPreview(draft[key])
    const url = URL.createObjectURL(file)
    previews.current.add(url)
    set(key, url)
  }

  function removePicture(kind: Picture) {
    heic.cancel(kind)
    setPictureErrors((p) => ({ ...p, [kind]: undefined }))
    delete files.current[kind]
    const key = kind === 'avatar' ? 'avatarUrl' : 'coverUrl'
    dropPreview(draft[key])
    set(key, undefined)
  }

  function setLink(index: number, field: 'label' | 'url', value: string) {
    set(
      'links',
      draft.links.map((l, i) => (i === index ? { ...l, [field]: value } : l)),
    )
  }

  /** Checks the draft as shown, so link errors keep the indices of its rows. */
  function validate(d: MyProfile): Errors {
    const next: Errors = {}
    if (!d.displayName.trim()) next.displayName = 'nameRequired'
    // `noValidate` skips the input's own min and max: a typed year can be anything.
    if (d.birthDate && (d.birthDate < EARLIEST_BIRTH_DATE || d.birthDate > today())) next.birthDate = 'birthDate'
    d.links.forEach((l, i) => {
      const label = l.label.trim()
      const url = l.url.trim()
      if (!label && !url) return // an empty row is dropped on save
      const e = {
        label: label ? undefined : ('linkLabel' as const),
        url: isWebUrl(url) ? undefined : ('linkUrl' as const),
      }
      if (e.label || e.url) next.links = { ...next.links, [i]: e }
    })
    return next
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (heic.reading) return
    const next = validate(draft)
    setErrors(next)
    if (next.displayName || next.birthDate || next.links) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    const cleaned: MyProfile = {
      ...draft,
      displayName: draft.displayName.trim(),
      summary: draft.summary.trim(),
      location: draft.location.trim(),
      music: draft.music.trim(),
      quote: draft.quote.trim(),
      // A row left completely empty is just dropped.
      links: draft.links
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => l.label || l.url),
    }
    setSaving(true)
    setSaveError(undefined)
    try {
      await save(cleaned, files.current)
      void navigate('/me')
      window.scrollTo(0, 0)
    } catch (error) {
      setSaving(false)
      setSaveError(
        error instanceof ApiError
          ? { message: error.message, details: error.issues.map((issue) => issue.message) }
          : { message: t('app.errors.unexpected'), details: [] },
      )
    }
  }

  const coverToken = ACCENT_TOKEN[draft.accent]
  const pictureError = (kind: Picture) => {
    const key = pictureErrors[kind]
    return key && t(`profileEdit.errors.picture.${key}`, { mb: LIMITS.uploadBytes / 1024 / 1024 })
  }

  return (
    <form
      className={`${page.stack} ${styles.page}`}
      onSubmit={(e) => void onSubmit(e)}
      noValidate
      // Picked pictures and choices aren't text: a hidden tab keeps them too (lib/appUpdate.ts).
      data-unsent={dirty || heic.reading || undefined}
    >
      <div className={styles.heading}>
        <h1 className={styles.title}>{t('profileEdit.title')}</h1>
        <Link to="/me" className={page.secondaryLink}>
          {t('profileEdit.toProfile')}
        </Link>
      </div>

      {/* Appearance: live preview, pictures, cover colour and pattern */}
      <Card padded={false} id="appearance" className={styles.appearance} aria-labelledby="appearance-title">
        <div className={styles.cardHead}>
          <CardTitle>
            <span id="appearance-title">{t('profileEdit.appearance')}</span>
          </CardTitle>
        </div>

        <div className={styles.preview}>
          <div
            className={`${profileStyles.cover} ${styles.previewCover}`}
            data-pattern={draft.coverUrl ? 'none' : draft.coverPattern}
            style={{ backgroundColor: `var(--color-${coverToken})` }}
          >
            {draft.coverUrl && <img src={draft.coverUrl} alt="" className={profileStyles.coverImage} />}
          </div>
          <div className={styles.previewIdentity}>
            <Avatar
              initial={initialOf(nameOf(draft))}
              color={avatarColorOf(profile.handle)}
              src={draft.avatarUrl}
              size={96}
              ring
              className={styles.previewAvatar}
            />
            <div className={styles.previewNames}>
              <b className={styles.previewName}>
                {nameOf(draft)}
                {profile.verified && <VerifiedBadge server={serverOf(profile.handle)} />}
              </b>
              <span className={styles.muted}>{profile.handle}</span>
            </div>
          </div>
        </div>

        <div className={styles.cardBody}>
          <div className={styles.pictures}>
            <PictureControl
              title={t('profileEdit.avatar')}
              hint={t('profileEdit.avatarHint')}
              hintId={ids.avatarHint}
              has={Boolean(draft.avatarUrl)}
              error={pictureError('avatar')}
              onPick={() => avatarInput.current?.click()}
              onRemove={() => removePicture('avatar')}
            />
            <PictureControl
              title={t('profileEdit.cover')}
              hint={t('profileEdit.coverHint')}
              hintId={ids.coverHint}
              has={Boolean(draft.coverUrl)}
              error={pictureError('cover')}
              onPick={() => coverInput.current?.click()}
              onRemove={() => removePicture('cover')}
            />
            <input
              ref={avatarInput}
              type="file"
              accept={PICTURE_ACCEPT}
              hidden
              aria-describedby={ids.avatarHint}
              onChange={(e) => pickPicture('avatar', e)}
            />
            <input
              ref={coverInput}
              type="file"
              accept={PICTURE_ACCEPT}
              hidden
              aria-describedby={ids.coverHint}
              onChange={(e) => pickPicture('cover', e)}
            />
          </div>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>{t('profileEdit.coverColor')}</legend>
            <div className={styles.swatches}>
              {ACCENTS.map((a) => (
                <label key={a} className={styles.swatch} title={t(`colors.${ACCENT_NAME[a]}`)}>
                  <input
                    type="radio"
                    name="accent"
                    className="visually-hidden"
                    checked={draft.accent === a}
                    onChange={() => set('accent', a)}
                  />
                  <span style={{ background: `var(--color-${ACCENT_TOKEN[a]})` }} aria-hidden="true" />
                  <span className="visually-hidden">{t(`colors.${ACCENT_NAME[a]}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>{t('profile.pattern')}</legend>
            <div className={styles.chips}>
              {COVER_PATTERNS.map((p) => (
                <label key={p} className={styles.chip}>
                  <input
                    type="radio"
                    name="coverPattern"
                    className="visually-hidden"
                    checked={draft.coverPattern === p}
                    onChange={() => set('coverPattern', p)}
                  />
                  {t(`profile.patterns.${p}`)}
                </label>
              ))}
            </div>
            {draft.coverUrl && <p className={styles.note}>{t('profileEdit.patternUnderPhoto')}</p>}
          </fieldset>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>{t('profileEdit.blocks')}</legend>
            <div className={styles.chips}>
              {OPTIONAL_SECTIONS.map((section) => (
                <label key={section} className={styles.chip}>
                  <input
                    type="checkbox"
                    className="visually-hidden"
                    checked={draft.sections.includes(section)}
                    onChange={(e) => set('sections', withSection(draft.sections, section, e.target.checked))}
                  />
                  {t(`profile.blocks.${section}`)}
                </label>
              ))}
            </div>
            <p className={styles.note}>{t('profileEdit.blocksHint')}</p>
          </fieldset>
        </div>
      </Card>

      {/* About */}
      <Card aria-labelledby="about-title">
        <CardTitle>
          <span id="about-title">{t('profileEdit.about')}</span>
        </CardTitle>
        <div className={styles.fields}>
          <TextField
            label={t('profileEdit.displayName')}
            name="displayName"
            autoComplete="name"
            maxLength={LIMITS.displayName}
            value={draft.displayName}
            onChange={(e) => set('displayName', e.target.value)}
            aside={<Counter value={draft.displayName} max={LIMITS.displayName} />}
            error={errors.displayName && t(`profileEdit.errors.${errors.displayName}`)}
            required
          />
          <TextField
            label={t('profileEdit.address')}
            value={profile.handle}
            readOnly
            hint={t('profileEdit.addressHint')}
            className={styles.readOnly}
          />
          <TextAreaField
            label={t('profileEdit.summary')}
            name="summary"
            rows={4}
            maxLength={LIMITS.summary}
            value={draft.summary}
            onChange={(e) => set('summary', e.target.value)}
            placeholder={t('profileEdit.summaryPlaceholder')}
            aside={<Counter value={draft.summary} max={LIMITS.summary} />}
          />
          <TextField
            label={t('profileEdit.location')}
            name="location"
            autoComplete="address-level2"
            maxLength={LIMITS.location}
            value={draft.location}
            onChange={(e) => set('location', e.target.value)}
            placeholder={t('profileEdit.locationPlaceholder')}
          />
          <TextAreaField
            label={t('profile.blocks.music')}
            name="music"
            rows={3}
            maxLength={LIMITS.music}
            value={draft.music}
            onChange={(e) => set('music', e.target.value)}
            placeholder={t('profileEdit.musicPlaceholder')}
            aside={<Counter value={draft.music} max={LIMITS.music} />}
          />
          <TextAreaField
            label={t('profile.blocks.quote')}
            name="quote"
            rows={2}
            maxLength={LIMITS.quote}
            value={draft.quote}
            onChange={(e) => set('quote', e.target.value)}
            placeholder={t('profileEdit.quotePlaceholder')}
            aside={<Counter value={draft.quote} max={LIMITS.quote} />}
          />
          <div className={styles.row}>
            <TextField
              label={t('profileEdit.birthDate')}
              type="date"
              name="bday"
              autoComplete="bday"
              min={EARLIEST_BIRTH_DATE}
              max={today()}
              value={draft.birthDate}
              onChange={(e) => set('birthDate', e.target.value)}
              error={errors.birthDate && t(`profileEdit.errors.${errors.birthDate}`)}
              className={styles.grow}
            />
            <div className={styles.selectField}>
              <label htmlFor={ids.birthVis} className={styles.selectLabel}>
                {t('profileEdit.birthDateVisibility')}
              </label>
              <select
                id={ids.birthVis}
                className={styles.select}
                value={draft.birthDateVisibility}
                disabled={!draft.birthDate}
                onChange={(e) => set('birthDateVisibility', e.target.value as MyProfile['birthDateVisibility'])}
              >
                {BIRTH_DATE_VISIBILITIES.map((v) => (
                  <option key={v} value={v}>
                    {t(`profileEdit.audience.${v}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </Card>

      {/* Links */}
      <Card aria-labelledby="links-title">
        <CardTitle count={`${draft.links.length}/${LIMITS.links}`}>
          <span id="links-title">{t('profileEdit.links')}</span>
        </CardTitle>
        <p className={page.mutedText}>{t('profileEdit.linksHint')}</p>
        {draft.links.length > 0 && (
          <ul className={styles.links}>
            {draft.links.map((link, i) => {
              const e = errors.links?.[i]
              return (
                // Rows have no stable id until the backend gives them one; order is the identity.
                // eslint-disable-next-line react/no-array-index-key
                <li key={i} className={styles.linkRow}>
                  <TextField
                    label={t('profileEdit.linkLabel')}
                    maxLength={LIMITS.linkLabel}
                    value={link.label}
                    onChange={(ev) => setLink(i, 'label', ev.target.value)}
                    error={e?.label && t(`profileEdit.errors.${e.label}`)}
                    className={styles.linkLabel}
                  />
                  <TextField
                    label={t('profileEdit.linkUrl')}
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="https://"
                    maxLength={2000}
                    value={link.url}
                    onChange={(ev) => setLink(i, 'url', ev.target.value)}
                    error={e?.url && t(`profileEdit.errors.${e.url}`)}
                    className={styles.grow}
                  />
                  <Button
                    variant="secondary"
                    className={styles.removeLink}
                    aria-label={t('profileEdit.removeLink', { label: link.label || link.url || i + 1 })}
                    onClick={() => {
                      set(
                        'links',
                        draft.links.filter((_, j) => j !== i),
                      )
                      setErrors((er) => ({ ...er, links: undefined }))
                    }}
                  >
                    {t('profileEdit.remove')}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
        {draft.links.length < LIMITS.links && (
          <div>
            <Button variant="secondary" size="sm" onClick={() => set('links', [...draft.links, { label: '', url: '' }])}>
              {t('profileEdit.addLink')}
            </Button>
          </div>
        )}
      </Card>

      {/* Privacy */}
      <Card aria-labelledby="privacy-title">
        <CardTitle>
          <span id="privacy-title">{t('profileEdit.privacy')}</span>
        </CardTitle>
        <ChoiceGroup
          name="profileVisibility"
          legend={t('profileEdit.profileVisibility')}
          options={PROFILE_VISIBILITIES.map((v) => ({
            value: v,
            label: t(`profileEdit.profileVisibilityOptions.${v}.label`),
            hint: t(`profileEdit.profileVisibilityOptions.${v}.hint`),
          }))}
          value={draft.profileVisibility}
          onChange={(v) => set('profileVisibility', v)}
        />
        <ChoiceGroup
          name="wallPolicy"
          legend={t('profileEdit.wallPolicy')}
          options={WALL_POLICIES.map((v) => ({
            value: v,
            label: t(`profileEdit.wallPolicyOptions.${v}.label`),
            hint: t(`profileEdit.wallPolicyOptions.${v}.hint`),
          }))}
          value={draft.wallPolicy}
          onChange={(v) => set('wallPolicy', v)}
        />
      </Card>

      {saveError && (
        <div className={styles.saveError} role="alert">
          <p>{saveError.message}</p>
          {saveError.details.length > 0 && (
            <ul>
              {saveError.details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className={styles.actions}>
        <span className={styles.status} role="status">
          {heic.reading ? t('composer.preparing') : saving ? t('profileEdit.saving') : dirty ? t('profileEdit.unsaved') : ''}
        </span>
        <Link to="/me" className={styles.cancel}>
          {t('profileEdit.cancel')}
        </Link>
        <Button type="submit" disabled={!dirty || saving || heic.reading} className={styles.save}>
          {t('profileEdit.save')}
        </Button>
      </div>
    </form>
  )
}

function Counter({ value, max }: { value: string; max: number }) {
  // UTF-16 units, as `maxLength` and the backend count them.
  const left = max - value.length
  // Only worth showing once the limit is near.
  if (left > max * 0.2) return null
  return <span className={styles.counter}>{left}</span>
}

function PictureControl(props: {
  title: string
  hint: string
  hintId: string
  has: boolean
  error?: string
  onPick: () => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className={styles.picture}>
      <b>{props.title}</b>
      <p id={props.hintId} className={styles.note}>
        {props.hint}
      </p>
      <div className={styles.pictureButtons}>
        <Button variant="secondary" size="sm" onClick={props.onPick}>
          {props.has ? t('profileEdit.change') : t('profileEdit.upload')}
        </Button>
        {props.has && (
          <Button variant="secondary" size="sm" onClick={props.onRemove}>
            {t('profileEdit.remove')}
          </Button>
        )}
      </div>
      {props.error && (
        <p className={styles.error} role="alert">
          {props.error}
        </p>
      )}
    </div>
  )
}

function ChoiceGroup<V extends string>(props: {
  name: string
  legend: string
  options: { value: V; label: string; hint: string }[]
  value: V
  onChange: (value: V) => void
}) {
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.groupLegend}>{props.legend}</legend>
      <div className={styles.choices}>
        {props.options.map((o) => (
          <label key={o.value} className={styles.choice}>
            <input
              type="radio"
              name={props.name}
              value={o.value}
              checked={props.value === o.value}
              onChange={() => props.onChange(o.value)}
            />
            <span>
              <span className={styles.choiceLabel}>{o.label}</span>
              <span className={styles.note}>{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
