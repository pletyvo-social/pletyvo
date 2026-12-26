import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router'
import { ActorAvatar } from '../components/ActorAvatar'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { TextAreaField } from '../components/TextAreaField'
import { TextField } from '../components/TextField'
import authorStyles from '../components/AuthorMarks.module.css'
import { errorText } from '../lib/api'
import { PICTURE_ACCEPT } from '../lib/heic'
import { useHeicPick } from '../lib/useHeicPick'
import { uploadImage } from '../lib/media'
import { ACCENT_TOKEN, type Accent, IMAGE_TYPES, LIMITS, initialOf, useMyProfile } from '../lib/myProfile'
import {
  createPersona,
  deletePersona,
  myPersonas,
  type OwnerVisibleTo,
  PERSONA_LIMITS,
  type Persona,
  type PersonaDraft,
  personaName,
  updatePersona,
} from '../lib/personas'
import { useResource } from '../lib/useResource'
import { serverOf, type GroupView } from '../lib/views'
import page from './Page.module.css'
import styles from './PersonasPage.module.css'

const ACCENTS: Accent[] = ['sand', 'oak', 'grey_wood', 'beige']
const VISIBILITIES: OwnerVisibleTo[] = ['members', 'moderators']

/** The form's picture: one picked here (not uploaded yet), the persona's own, or none. */
type Picture = { file: File | null; url: string | null }

/**
 * `/g/:slug/personas`: the user's personas in a group. A form to make one
 * or change one (`?edit=<name>` opens that one), how others will see it,
 * and the list, with deleting.
 */
export function PersonasPage() {
  const { t } = useTranslation()
  const { slug = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { profile } = useMyProfile()
  const group = useResource<GroupView>(`/groups/${encodeURIComponent(slug)}`)
  const view = group.loaded.status === 'ready' ? group.loaded.data : null
  const active = view?.membership?.status === 'active'
  const [mine, setMine] = useState<Persona[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const [editing, setEditing] = useState<Persona | null>(null)
  const [name, setName] = useState('')
  const [bio, setBio] = useState('')
  const [accent, setAccent] = useState<Accent>('sand')
  const [ownerVisibleTo, setOwnerVisibleTo] = useState<OwnerVisibleTo>('moderators')
  const [picture, setPicture] = useState<Picture>({ file: null, url: null })
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const heic = useHeicPick<'avatar'>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [viewAs, setViewAs] = useState<'member' | 'moderator'>('member')
  const [confirming, setConfirming] = useState<Persona | null>(null)
  const [withPosts, setWithPosts] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const formId = useId()

  useEffect(() => {
    if (!active) return
    let live = true
    myPersonas(slug).then(
      (found) => live && setMine(found),
      (failure: unknown) => live && setLoadError(errorText(failure)),
    )
    return () => {
      live = false
    }
  }, [slug, active, attempt])

  // `?edit=<name>` from a persona's page opens that one, once the list is in.
  const asked = params.get('edit')
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!asked || !mine || opened.current === asked) return
    opened.current = asked
    const found = mine.find((p) => p.actor.username === asked)
    if (found) startEditing(found)
  })

  // A picked picture's preview lives as long as it's picked.
  useEffect(() => {
    const url = picture.file ? picture.url : null
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [picture])

  if (group.loaded.status !== 'ready') {
    return (
      <LoadState
        failed={group.loaded.status === 'failed'}
        message={group.loaded.status === 'failed' ? errorText(group.loaded.error) : undefined}
        onRetry={group.retry}
      />
    )
  }
  const g = group.loaded.data

  function startEditing(persona: Persona) {
    setEditing(persona)
    setName(persona.actor.displayName ?? '')
    setBio(persona.bio ?? '')
    setAccent(persona.accent)
    setOwnerVisibleTo(persona.ownerVisibleTo ?? 'moderators')
    heic.cancel('avatar')
    setPicture({ file: null, url: persona.actor.avatar?.url ?? null })
    setTouched(false)
    setError('')
    setSaved('')
  }

  function startNew() {
    setEditing(null)
    setName('')
    setBio('')
    setAccent('sand')
    setOwnerVisibleTo('moderators')
    heic.cancel('avatar')
    setPicture({ file: null, url: null })
    setTouched(false)
    setError('')
    if (asked) setParams({}, { replace: true })
  }

  const trimmed = name.trim()
  const nameError = touched && !trimmed ? t('persona.nameRequired') : undefined
  const live = mine ?? []
  const full = !editing && live.length >= PERSONA_LIMITS.perGroup
  const closed = !editing && !g.personasAllowed

  function pick(file: File | undefined) {
    if (file) heic.read('avatar', file, (ready) => take(ready, file.name))
  }

  function take(file: File | null, name: string) {
    if (!file) return setError(t('composer.errors.broken', { name }))
    if (!IMAGE_TYPES.includes(file.type) || file.size > LIMITS.uploadBytes) {
      setError(t('persona.avatarHint'))
      return
    }
    setPicture({ file, url: URL.createObjectURL(file) })
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!trimmed || busy || heic.reading) return
    setBusy(true)
    setError('')
    setSaved('')
    try {
      const uploaded = picture.file ? await uploadImage('avatar', picture.file) : null
      if (editing) {
        const change: Partial<PersonaDraft> = {}
        if (trimmed !== (editing.actor.displayName ?? '')) change.name = trimmed
        if ((bio.trim() || null) !== editing.bio) change.bio = bio.trim() || null
        if (accent !== editing.accent) change.accent = accent
        if (ownerVisibleTo !== editing.ownerVisibleTo) change.ownerVisibleTo = ownerVisibleTo
        if (uploaded) change.avatarMediaId = uploaded
        else if (!picture.url && editing.actor.avatar) change.avatarMediaId = null
        const updated = Object.keys(change).length > 0 ? await updatePersona(personaName(editing), change) : editing
        setMine((list) => (list ?? []).map((p) => (p.actor.id === updated.actor.id ? updated : p)))
        setEditing(updated)
        setPicture({ file: null, url: updated.actor.avatar?.url ?? null })
        setSaved(t('persona.updated'))
      } else {
        const made = await createPersona(slug, {
          name: trimmed,
          bio: bio.trim() || null,
          avatarMediaId: uploaded,
          accent,
          ownerVisibleTo,
        })
        setMine((list) => [...(list ?? []), made])
        startNew()
        setSaved(t('persona.created', { name: made.actor.displayName }))
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  async function remove(persona: Persona) {
    setConfirming(null)
    setError('')
    setBusy(true)
    try {
      await deletePersona(personaName(persona), withPosts)
      setMine((list) => (list ?? []).filter((p) => p.actor.id !== persona.actor.id))
      if (editing?.actor.id === persona.actor.id) startNew()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const shownName = trimmed || t('persona.name')
  const me = profile.displayName || profile.username
  const writtenByLine =
    ownerVisibleTo === 'members' ? `${t('post.writtenBy')} ${me}` : viewAs === 'moderator' ? null : undefined

  return (
    <div className={page.stack}>
      <div className={styles.intro}>
        <Link to={`/g/${slug}`} className={styles.back}>
          ← {t('persona.back', { group: g.name })}
        </Link>
        <h1 className={styles.title}>{t('persona.title')}</h1>
        <p className={page.mutedText}>{t('persona.intro')}</p>
      </div>

      {!active ? (
        <Card>
          <p>{t('persona.notMember')}</p>
        </Card>
      ) : (
        <>
          <div className={styles.columns}>
            <Card className={styles.formCard}>
              <CardTitle>{editing ? t('persona.editTitle') : t('persona.newTitle', { group: g.name })}</CardTitle>
              {mine === null ? (
                // The form waits for the list: what it adds must not be overwritten by a late answer.
                !loadError && <LoadState failed={false} onRetry={() => {}} />
              ) : closed ? (
                <p className={styles.notice} role="status">
                  {t('persona.off')}
                </p>
              ) : full ? (
                <p className={styles.notice} role="status">
                  {t('persona.limitReached', { count: PERSONA_LIMITS.perGroup })}
                </p>
              ) : (
                <form id={formId} className={styles.form} onSubmit={(e) => void submit(e)} noValidate aria-busy={busy || undefined}>
                  <div className={styles.avatarRow}>
                    <Avatar
                      initial={initialOf(shownName)}
                      color={ACCENT_TOKEN[accent]}
                      src={picture.url ?? undefined}
                      size={88}
                      dashed
                    />
                    <div className={styles.avatarTools}>
                      <span className={styles.label}>{t('persona.avatar')}</span>
                      <div className={styles.swatches}>
                        <input
                          ref={fileInput}
                          type="file"
                          accept={PICTURE_ACCEPT}
                          className="visually-hidden"
                          tabIndex={-1}
                          onChange={(e) => {
                            pick(e.target.files?.[0])
                            e.target.value = ''
                          }}
                        />
                        <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}>
                          <Icon name="image" size={16} />
                          {t('persona.upload')}
                        </Button>
                        {picture.url ? (
                          <Button variant="secondary" size="sm" onClick={() => {
                              heic.cancel('avatar')
                              setPicture({ file: null, url: null })
                            }}>
                            {t('persona.removePhoto')}
                          </Button>
                        ) : (
                          <>
                            <span className={page.mutedText}>{t('persona.orColor')}</span>
                            {ACCENTS.map((value, n) => (
                              <button
                                key={value}
                                type="button"
                                className={styles.swatch}
                                style={{ background: `var(--color-${ACCENT_TOKEN[value]})` }}
                                aria-label={t('persona.color', { n: n + 1 })}
                                aria-pressed={accent === value}
                                onClick={() => setAccent(value)}
                              />
                            ))}
                          </>
                        )}
                      </div>
                      <span className={styles.hint} role="status">
                        {t(heic.reading ? 'composer.preparing' : 'persona.avatarHint')}
                      </span>
                    </div>
                  </div>

                  <TextField
                    label={t('persona.name')}
                    name="name"
                    value={name}
                    maxLength={PERSONA_LIMITS.name}
                    placeholder={t('persona.namePlaceholder')}
                    error={nameError}
                    aside={t('persona.counter', { count: [...name].length, max: PERSONA_LIMITS.name })}
                    onChange={(e) => {
                      setName(e.target.value)
                      setTouched(true)
                    }}
                  />
                  <TextAreaField
                    label={t('persona.bio')}
                    name="bio"
                    rows={3}
                    value={bio}
                    maxLength={PERSONA_LIMITS.bio}
                    placeholder={t('persona.bioPlaceholder')}
                    aside={t('persona.counter', { count: [...bio].length, max: PERSONA_LIMITS.bio })}
                    onChange={(e) => setBio(e.target.value)}
                  />

                  <fieldset className={styles.fieldset}>
                    <legend className={styles.label}>{t('persona.whoSees')}</legend>
                    {VISIBILITIES.map((value) => (
                      <label key={value} className={styles.choice}>
                        <input
                          type="radio"
                          name="ownerVisibleTo"
                          checked={ownerVisibleTo === value}
                          onChange={() => setOwnerVisibleTo(value)}
                        />
                        <span>
                          <span className={styles.choiceLabel}>{t(value === 'members' ? 'persona.all' : 'persona.mods')}</span>
                          <span className={styles.hint}>
                            {value === 'members' ? t('persona.allHint', { name: me }) : t('persona.modsHint')}
                          </span>
                        </span>
                      </label>
                    ))}
                    <p className={styles.note}>{t('persona.modsAlways')}</p>
                    <p className={styles.hint}>{t('persona.serverNote', { server: serverOf(profile.handle) })}
                      {serverOf(g.handle) !== serverOf(profile.handle) && (
                        <> {t('persona.groupServerNote', { server: serverOf(g.handle) })}</>
                      )}</p>
                  </fieldset>

                  <p className={styles.notice}>{t('persona.scope')}</p>

                  <div className={styles.buttons}>
                    {editing && (
                      <Button variant="secondary" disabled={busy} onClick={startNew}>
                        {t('persona.cancel')}
                      </Button>
                    )}
                    <Button type="submit" disabled={busy || heic.reading}>
                      {editing ? t('persona.save') : t('persona.create')}
                    </Button>
                  </div>
                </form>
              )}
              {error && (
                <p role="alert" className={styles.error}>
                  {error}
                </p>
              )}
              {saved && (
                <p role="status" className={styles.saved}>
                  {saved}
                </p>
              )}
            </Card>

            <aside className={styles.preview} aria-label={t('persona.preview')}>
              <div className={styles.previewHead}>
                <h2 className={styles.previewTitle}>{t('persona.preview')}</h2>
                <div role="group" aria-label={t('persona.viewAs')} className={styles.viewAs}>
                  <span>{t('persona.viewAs')}</span>
                  {(['member', 'moderator'] as const).map((who) => (
                    <button key={who} type="button" aria-pressed={viewAs === who} onClick={() => setViewAs(who)}>
                      {t(`persona.${who}`)}
                    </button>
                  ))}
                </div>
              </div>
              <Card className={styles.sample}>
                <div className={styles.sampleHead}>
                  <Avatar
                    initial={initialOf(shownName)}
                    color={ACCENT_TOKEN[accent]}
                    src={picture.url ?? undefined}
                    dashed
                  />
                  <div>
                    <span className={styles.sampleName}>{shownName}</span>
                    <span className={authorStyles.chip}>{t('post.chipPersona')}</span>
                    <div className={styles.hint}>{writtenByLine ?? g.name}</div>
                  </div>
                </div>
                {writtenByLine === null && (
                  <p className={authorStyles.modsLine}>
                    <Icon name="lock" size={12} />
                    {t('post.writtenBy')} {me} · {t('post.modsOnly')}
                  </p>
                )}
                <p className={styles.sampleText}>{bio.trim() || t('persona.samplePost')}</p>
              </Card>
            </aside>
          </div>

          <Card>
            <CardTitle>{t('persona.mine')}</CardTitle>
            {mine === null ? (
              <LoadState
                failed={!!loadError}
                message={loadError || undefined}
                onRetry={() => {
                  setLoadError('')
                  setAttempt((n) => n + 1)
                }}
              />
            ) : (
              <ul className={styles.list}>
                {live.map((persona) => {
                  return (
                    <li key={persona.actor.id} className={styles.row}>
                      <ActorAvatar actor={persona.actor} size={40} />
                      <div className={styles.rowText}>
                        <Link to={`/persona/${personaName(persona)}`} className={styles.rowName}>
                          {persona.actor.displayName}
                        </Link>
                        <span className={styles.hint}>
                          {t(persona.ownerVisibleTo === 'members' ? 'persona.visibleToAll' : 'persona.visibleToMods')}
                        </span>
                      </div>
                      <Button variant="secondary" size="sm" disabled={busy} onClick={() => startEditing(persona)}>
                        {t('persona.edit')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          setWithPosts(false)
                          setConfirming(persona)
                        }}
                      >
                        {t('persona.delete')}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
            <div className={styles.addRow}>
              {editing && !(live.length >= PERSONA_LIMITS.perGroup) && g.personasAllowed && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={startNew}>
                  + {t('persona.add')}
                </Button>
              )}
              <span className={styles.hint}>{t('persona.limit', { count: PERSONA_LIMITS.perGroup })}</span>
            </div>
          </Card>

          <ConfirmDialog
            open={confirming !== null}
            title={t('persona.deleteTitle', { name: confirming?.actor.displayName ?? '' })}
            confirmLabel={t('persona.delete')}
            onConfirm={() => confirming && void remove(confirming)}
            onCancel={() => setConfirming(null)}
          >
            <p>{withPosts ? t('persona.deleteBodyWithPosts') : t('persona.deleteBody')}</p>
            <label className={styles.choice}>
              <input type="checkbox" checked={withPosts} onChange={(e) => setWithPosts(e.target.checked)} />
              <span>
                <span className={styles.choiceLabel}>{t('persona.deleteWithPosts')}</span>
                <span className={styles.hint}>{t('persona.deleteWithPostsHint')}</span>
              </span>
            </label>
          </ConfirmDialog>
        </>
      )}
    </div>
  )
}
