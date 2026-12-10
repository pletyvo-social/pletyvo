import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation, useNavigate } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { TextAreaField } from '../components/TextAreaField'
import { TextField } from '../components/TextField'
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
  PROFILE_VISIBILITIES,
  useMyProfile,
  WALL_POLICIES,
  type MyProfile,
  type PictureFiles,
} from '../lib/myProfile'
import { ApiError } from '../lib/api'
import { ME_ID, users } from '../mocks/data'
import page from './Page.module.css'
import profileStyles from './ProfilePage.module.css'
import styles from './EditProfilePage.module.css'

const me = users[ME_ID]

/** Swatch labels reuse the palette's colour names. */
const ACCENT_NAME = { sand: 'sand', oak: 'oak', grey_wood: 'greyWood', beige: 'beige' } as const

type Picture = 'avatar' | 'cover'
type PictureError = 'type' | 'size'
/** Keys under profileEdit.errors, translated at render time so they follow the language. */
type Errors = {
  displayName?: 'nameRequired'
  links?: Record<number, { label?: 'linkLabel'; url?: 'linkUrl' }>
}

const today = () => new Date().toISOString().slice(0, 10)

export function EditProfilePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { hash } = useLocation()
  const { profile, save } = useMyProfile()
  const [draft, setDraft] = useState<MyProfile>(profile)
  const [errors, setErrors] = useState<Errors>({})
  const [pictureErrors, setPictureErrors] = useState<Partial<Record<Picture, PictureError>>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ message: string; details: string[] }>()
  // The picked files, uploaded on save; the draft holds only their previews.
  const files = useRef<PictureFiles>({})
  const ids = { birthVis: useId(), avatarHint: useId(), coverHint: useId() }
  const avatarInput = useRef<HTMLInputElement>(null)
  const coverInput = useRef<HTMLInputElement>(null)

  const dirty = JSON.stringify(draft) !== JSON.stringify(profile)

  // "Appearance" on the profile page links straight to that card.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash])

  function set<K extends keyof MyProfile>(key: K, value: MyProfile[K]) {
    setDraft((d) => ({ ...d, [key]: value }))
  }

  function pickPicture(kind: Picture, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // choosing the same file again still fires change
    if (!file) return
    const error: PictureError | undefined = !IMAGE_TYPES.includes(file.type)
      ? 'type'
      : file.size > LIMITS.uploadBytes
        ? 'size'
        : undefined
    setPictureErrors((p) => ({ ...p, [kind]: error }))
    if (error) return
    files.current[kind] = file
    set(kind === 'avatar' ? 'avatarUrl' : 'coverUrl', URL.createObjectURL(file))
  }

  function removePicture(kind: Picture) {
    setPictureErrors((p) => ({ ...p, [kind]: undefined }))
    delete files.current[kind]
    set(kind === 'avatar' ? 'avatarUrl' : 'coverUrl', undefined)
  }

  function setLink(index: number, field: 'label' | 'url', value: string) {
    set(
      'links',
      draft.links.map((l, i) => (i === index ? { ...l, [field]: value } : l)),
    )
  }

  function validate(d: MyProfile): Errors {
    const next: Errors = {}
    if (!d.displayName.trim()) next.displayName = 'nameRequired'
    d.links.forEach((l, i) => {
      const e = {
        label: l.label.trim() ? undefined : ('linkLabel' as const),
        url: isWebUrl(l.url) ? undefined : ('linkUrl' as const),
      }
      if (e.label || e.url) next.links = { ...next.links, [i]: e }
    })
    return next
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const cleaned: MyProfile = {
      ...draft,
      displayName: draft.displayName.trim(),
      summary: draft.summary.trim(),
      location: draft.location.trim(),
      // A row left completely empty is just dropped.
      links: draft.links
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => l.label || l.url),
    }
    const next = validate(cleaned)
    setErrors(next)
    if (next.displayName || next.links) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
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
    <form className={`${page.stack} ${styles.page}`} onSubmit={(e) => void onSubmit(e)} noValidate>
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
              color={me.avatarColor}
              src={draft.avatarUrl}
              size={96}
              ring
              className={styles.previewAvatar}
            />
            <div className={styles.previewNames}>
              <b className={styles.previewName}>{nameOf(draft)}</b>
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
              accept={IMAGE_TYPES.join(',')}
              hidden
              aria-describedby={ids.avatarHint}
              onChange={(e) => pickPicture('avatar', e)}
            />
            <input
              ref={coverInput}
              type="file"
              accept={IMAGE_TYPES.join(',')}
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
          <div className={styles.row}>
            <TextField
              label={t('profileEdit.birthDate')}
              type="date"
              name="bday"
              autoComplete="bday"
              min="1900-01-01"
              max={today()}
              value={draft.birthDate}
              onChange={(e) => set('birthDate', e.target.value)}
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
          {saving ? t('profileEdit.saving') : dirty ? t('profileEdit.unsaved') : ''}
        </span>
        <Link to="/me" className={styles.cancel}>
          {t('profileEdit.cancel')}
        </Link>
        <Button type="submit" disabled={!dirty || saving} className={styles.save}>
          {t('profileEdit.save')}
        </Button>
      </div>
    </form>
  )
}

function Counter({ value, max }: { value: string; max: number }) {
  const left = max - [...value].length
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
