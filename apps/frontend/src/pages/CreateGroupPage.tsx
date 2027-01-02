import { ApiError } from '@pletyvo/api-client/api'
import { uploadImage } from '@pletyvo/api-client/media'
import {
  cleanSlug,
  createGroup,
  GROUP_LIMITS,
  isValidTopic,
  JOIN_POLICIES,
  normalizeTopic,
  POST_POLICIES,
  SLUG_PATTERN,
  suggestSlug,
  updateGroup,
} from '@pletyvo/core/groups'
import { ACCENT_TOKEN, ACCENTS, COVER_PATTERNS, IMAGE_TYPES, initialOf, LIMITS, useMyProfile } from '@pletyvo/core/myProfile'
import { usePicturePick } from '@pletyvo/core/usePicturePick'
import { avatarColorOf, serverOf } from '@pletyvo/core/views'
import type { Accent, CoverPattern, GroupChange, GroupView, JoinPolicy, PostPolicy } from '@pletyvo/types'
import { type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { leaving } from '../components/leaving'
import { Card, CardTitle } from '../components/Card'
import cover from '../components/CoverPattern.module.css'
import { Icon, type IconName } from '../components/Icon'
import { TextAreaField } from '../components/TextAreaField'
import { TextField } from '../components/TextField'
import { browserFiles } from '../lib/draftImages'
import { PICTURE_ACCEPT } from '../lib/heic'
import page from './Page.module.css'
import styles from './CreateGroupPage.module.css'

const ACCENT_NAME = { sand: 'sand', oak: 'oak', grey_wood: 'greyWood', beige: 'beige' } as const
const JOIN_ICON: Record<JoinPolicy, IconName> = { open: 'globe', request: 'shield', invite: 'lock' }

type Field = 'name' | 'slug' | 'description' | 'rules' | 'topics'
const FIELDS: readonly Field[] = ['name', 'slug', 'description', 'rules', 'topics']

type Picture = 'avatar' | 'cover'
/** A picture as the form holds it: the group's own, a new file, or none. */
type PictureState = { url: string | null; file?: File; error?: 'type' | 'size' | 'broken' }
/** Problems by field: a key under groupCreate.errors, or the server's own words. */
type Errors = Partial<Record<Field, { key?: string; server?: string }>>

/** `/g/new`: the form for a new group, with a preview of how others will see it. */
export function CreateGroupPage() {
  return <GroupForm />
}

/**
 * A group's form: empty for a new group, or the group's settings, where the
 * slug stays as it is and the pictures can change.
 */
/**
 * A new group's form, or `group`'s settings with the settings' `tabs` under
 * the title: given whether the form is saving, when no link may leave it.
 */
export function GroupForm({ group, tabs }: { group?: GroupView; tabs?: (busy: boolean) => ReactNode }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const host = serverOf(group?.handle ?? profile.handle) ?? ''
  const topicId = useId()
  const topicInput = useRef<HTMLInputElement>(null)
  const joinFields = useRef<HTMLFieldSetElement>(null)
  const avatarInput = useRef<HTMLInputElement>(null)
  const coverInput = useRef<HTMLInputElement>(null)
  const editing = group !== undefined
  const back = group ? `/g/${group.slug}` : '/groups'

  const [name, setName] = useState(group?.name ?? '')
  const [slug, setSlug] = useState(group?.slug ?? '')
  // The slug follows the name until the person types one of their own.
  const [slugEdited, setSlugEdited] = useState(editing)
  const [description, setDescription] = useState(group?.description ?? '')
  const [rules, setRules] = useState(group?.rules ?? '')
  const [topics, setTopics] = useState<string[]>(group?.topics ?? [])
  const [topicDraft, setTopicDraft] = useState('')
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>(group?.joinPolicy ?? 'open')
  const [postPolicy, setPostPolicy] = useState<PostPolicy>(group?.postPolicy ?? 'members')
  const [personasAllowed, setPersonasAllowed] = useState(group?.personasAllowed ?? true)
  const [membersWriteAsGroup, setMembersWriteAsGroup] = useState(group?.membersWriteAsGroup ?? false)
  const [membersHidden, setMembersHidden] = useState(group?.membersHidden ?? false)
  const [hiddenFromSearch, setHiddenFromSearch] = useState(group?.hiddenFromSearch ?? false)
  const [accent, setAccent] = useState<Accent>(group?.appearance.accent ?? 'oak')
  const [coverPattern, setCoverPattern] = useState<CoverPattern>(group?.appearance.coverPattern ?? 'weave')
  const [pictures, setPictures] = useState<Record<Picture, PictureState>>({
    avatar: { url: group?.appearance.avatar?.url ?? null },
    cover: { url: group?.appearance.cover?.url ?? null },
  })
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const heic = usePicturePick<Picture>(browserFiles)

  const errorOf = (field: Field) => {
    const e = errors[field]
    return e && (e.server ?? t(`groupCreate.errors.${e.key}` as 'groupCreate.errors.nameRequired'))
  }
  const clearError = (field: Field) => setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev))

  // Previews of picked files, let go when replaced or when the form closes.
  const previews = useRef(new Set<string>())
  useEffect(() => {
    const urls = previews.current
    return () => urls.forEach((url) => URL.revokeObjectURL(url))
  }, [])
  function dropPreview(url: string | null) {
    if (url && previews.current.delete(url)) URL.revokeObjectURL(url)
  }

  function pickPicture(kind: Picture, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // choosing the same file again still fires change
    if (file) heic.read(kind, file, (ready) => takePicture(kind, ready))
  }

  function takePicture(kind: Picture, file: File | null) {
    if (!file) return setPictures((p) => ({ ...p, [kind]: { ...p[kind], error: 'broken' } }))
    const error = !IMAGE_TYPES.includes(file.type) ? 'type' : file.size > LIMITS.uploadBytes ? 'size' : undefined
    if (error) return setPictures((p) => ({ ...p, [kind]: { ...p[kind], error } }))
    dropPreview(pictures[kind].url)
    const url = URL.createObjectURL(file)
    previews.current.add(url)
    setPictures((p) => ({ ...p, [kind]: { url, file } }))
  }

  function removePicture(kind: Picture) {
    heic.cancel(kind)
    dropPreview(pictures[kind].url)
    setPictures((p) => ({ ...p, [kind]: { url: null } }))
  }

  const pictureError = (kind: Picture) => {
    const key = pictures[kind].error
    return key && t(`profileEdit.errors.picture.${key}`, { mb: LIMITS.uploadBytes / 1024 / 1024 })
  }

  function changeName(value: string) {
    setName(value)
    clearError('name')
    if (!slugEdited) {
      setSlug(suggestSlug(value))
      clearError('slug')
    }
  }

  function changeSlug(value: string) {
    const cleaned = cleanSlug(value)
    setSlug(cleaned)
    // Clearing the field gives the name's suggestion back.
    setSlugEdited(cleaned !== '')
    clearError('slug')
  }

  /**
   * Adds the words as topics, up to the first one that can't be. `keep` stays
   * in the box on success; on failure the box holds the rest, to be fixed.
   * A full list has no room for `keep` either, so that is a failure too.
   * Gives back the topics the form now has.
   */
  function commitTopics(words: string[], keep = ''): { ok: boolean; topics: string[] } {
    let next = topics
    let failure: { at: number; key: string } | undefined
    for (const [at, word] of words.entries()) {
      const topic = normalizeTopic(word)
      if (topic === '') continue
      if (!isValidTopic(topic)) {
        failure = { at, key: 'topicFormat' }
        break
      }
      if (next.includes(topic)) continue
      if (next.length >= GROUP_LIMITS.topics) {
        failure = { at, key: 'topicsMax' }
        break
      }
      next = [...next, topic]
    }
    const full = next.length >= GROUP_LIMITS.topics
    const kept = normalizeTopic(keep)
    if (!failure && full && kept !== '' && !next.includes(kept)) failure = { at: words.length, key: 'topicsMax' }
    const draft = failure ? [...words.slice(failure.at), keep].filter(Boolean).join(',') : full && kept === '' ? '' : keep
    // A full list shows the box only while it holds words: when it goes, put focus on the next field.
    if (full && draft === '' && document.activeElement === topicInput.current) refocus.current = 'next'
    if (next !== topics) setTopics(next)
    setTopicDraft(draft)
    if (failure) {
      const { key } = failure
      setErrors((prev) => ({ ...prev, topics: { key } }))
      return { ok: false, topics: next }
    }
    clearError('topics')
    return { ok: true, topics: next }
  }

  function removeTopic(topic: string) {
    setTopics(topics.filter((t) => t !== topic))
    clearError('topics')
    // The box may not be on the page yet (the list was full): focus it once it is.
    refocus.current = 'topic'
  }

  // Where focus goes once a change to the topics or the box has been drawn.
  const refocus = useRef<'topic' | 'next' | null>(null)
  useEffect(() => {
    const target = refocus.current
    refocus.current = null
    if (target === 'topic') topicInput.current?.focus()
    else if (target === 'next') joinFields.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
  }, [topics, topicDraft])

  function changeTopicDraft(e: ChangeEvent<HTMLInputElement>) {
    const value = e.target.value
    // A comma that came by paste or a soft keyboard never reaches keydown.
    const words = value.includes(',') && !(e.nativeEvent as InputEvent).isComposing ? value.split(',') : [value]
    commitTopics(words.slice(0, -1), words[words.length - 1])
  }

  function topicKey(e: KeyboardEvent<HTMLInputElement>) {
    // While an input method is composing, Enter picks a candidate: leave it alone.
    // Safari reports that Enter as keyCode 229 with isComposing already false.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    // Enter adds the topic rather than sending the whole form.
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      commitTopics([topicDraft])
    }
  }

  function check(): Errors {
    const found: Errors = {}
    if (name.trim() === '') found.name = { key: 'nameRequired' }
    if (editing) return found
    if (slug.length < GROUP_LIMITS.slugMin) found.slug = { key: slug === '' ? 'slugRequired' : 'slugShort' }
    else if (!SLUG_PATTERN.test(slug)) found.slug = { key: 'slugFormat' }
    return found
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || heic.reading) return
    // A topic still in the box counts, as long as it is one.
    const pending = normalizeTopic(topicDraft)
    let allTopics = topics
    if (pending) {
      const added = commitTopics([topicDraft])
      if (!added.ok) return focusFirstError()
      allTopics = added.topics
    }
    const found = check()
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length > 0) {
      focusFirstError()
      return
    }
    setBusy(true)
    try {
      if (group) {
        const change = await changes(group, allTopics)
        // Nothing changed: the server refuses an empty change, and there is nothing to save.
        if (Object.keys(change).length > 0) await updateGroup(group.slug, change)
        navigate(back, { replace: true })
        return
      }
      const created = await createGroup({
        slug,
        name: name.trim(),
        description: description.trim() || undefined,
        rules: rules.trim() || undefined,
        topics: allTopics.slice(0, GROUP_LIMITS.topics),
        joinPolicy,
        postPolicy,
        accent,
        coverPattern,
      })
      navigate(`/g/${created.slug}`, { replace: true })
    } catch (failure) {
      setBusy(false)
      showError(failure)
    }
  }

  /** What differs from the group as it was; new pictures are uploaded first. */
  async function changes(was: GroupView, allTopics: string[]): Promise<GroupChange> {
    const change: GroupChange = {}
    const text = (value: string) => value.trim() || null
    if (name.trim() !== was.name) change.name = name.trim()
    if (text(description) !== was.description) change.description = text(description)
    if (text(rules) !== was.rules) change.rules = text(rules)
    const nextTopics = allTopics.slice(0, GROUP_LIMITS.topics)
    if (nextTopics.join('\n') !== was.topics.join('\n')) change.topics = nextTopics
    if (joinPolicy !== was.joinPolicy) change.joinPolicy = joinPolicy
    if (postPolicy !== was.postPolicy) change.postPolicy = postPolicy
    if (personasAllowed !== was.personasAllowed) change.personasAllowed = personasAllowed
    if (membersWriteAsGroup !== was.membersWriteAsGroup) change.membersWriteAsGroup = membersWriteAsGroup
    if (membersHidden !== was.membersHidden) change.membersHidden = membersHidden
    if (hiddenFromSearch !== was.hiddenFromSearch) change.hiddenFromSearch = hiddenFromSearch
    if (accent !== was.appearance.accent) change.accent = accent
    if (coverPattern !== was.appearance.coverPattern) change.coverPattern = coverPattern
    const [avatarId, coverId] = await Promise.all([
      pictures.avatar.file && uploadImage('avatar', pictures.avatar.file),
      pictures.cover.file && uploadImage('cover', pictures.cover.file),
    ])
    if (avatarId) change.avatarMediaId = avatarId
    else if (!pictures.avatar.url && was.appearance.avatar) change.avatarMediaId = null
    if (coverId) change.coverMediaId = coverId
    else if (!pictures.cover.url && was.appearance.cover) change.coverMediaId = null
    return change
  }

  function showError(failure: unknown) {
    if (!(failure instanceof ApiError)) return setFormError(t('app.errors.unexpected'))
    if (failure.code === 'NAME_TAKEN') {
      setErrors({ slug: { key: 'slugTaken' } })
      return focusFirstError()
    }
    if (failure.code === 'VALIDATION_FAILED') {
      const found: Errors = {}
      for (const issue of failure.issues) {
        const field = issue.path.split('.')[0] as Field
        if (FIELDS.includes(field)) found[field] ??= { server: issue.message }
      }
      if (Object.keys(found).length > 0) {
        setErrors(found)
        return focusFirstError()
      }
    }
    setFormError(failure.message)
  }

  function focusFirstError() {
    // After React has drawn the errors.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
  }

  const shownName = name.trim() || t('groupCreate.namePlaceholder')
  const handle = group?.handle ?? `@${slug || t('groupCreate.slugPlaceholder')}@${host}`

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <div className={styles.heading}>
          <Link to={back} className={styles.back} {...leaving(busy)}>
            <Icon name="chevronLeft" size={16} />
            {group ? group.name : t('groupCreate.back')}
          </Link>
          <h1 className={styles.title}>{group ? t('groupSettings.title') : t('groupCreate.title')}</h1>
        </div>
        {tabs?.(busy)}

        <Card as="form" className={styles.form} onSubmit={(e: FormEvent) => void submit(e)} noValidate aria-busy={busy || undefined}>
          {/* Nothing to change while the form is on its way: later edits would be lost. */}
          <fieldset className={styles.busy} disabled={busy}>
            <TextField
              label={t('groupCreate.name')}
              name="name"
              autoComplete="off"
              maxLength={GROUP_LIMITS.name}
              placeholder={t('groupCreate.namePlaceholder')}
              value={name}
              onChange={(e) => changeName(e.target.value)}
              suffix={`${name.length} / ${GROUP_LIMITS.name}`}
              error={errorOf('name')}
              required
            />

            {group ? (
              <div className={styles.field}>
                <span className={styles.label}>{t('groupCreate.slug')}</span>
                <span className={styles.fixed}>{group.handle}</span>
                <p className={styles.hint}>{t('groupSettings.slugFixed')}</p>
              </div>
            ) : (
            <TextField
              label={t('groupCreate.slug')}
              name="slug"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="text"
              maxLength={GROUP_LIMITS.slugMax}
              placeholder={t('groupCreate.slugPlaceholder')}
              value={slug}
              onChange={(e) => changeSlug(e.target.value)}
              lead="@"
              suffix={`@${host}`}
              hint={t('groupCreate.slugHint')}
              error={errorOf('slug')}
              required
            />
            )}

            <TextAreaField
              label={t('groupCreate.description')}
              name="description"
              rows={3}
              maxLength={GROUP_LIMITS.description}
              placeholder={t('groupCreate.descriptionPlaceholder')}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value)
                clearError('description')
              }}
              aside={
                <span className={styles.counter}>
                  {description.length} / {GROUP_LIMITS.description}
                </span>
              }
              error={errorOf('description')}
            />

            <TextAreaField
              label={t('groupCreate.rules')}
              name="rules"
              rows={4}
              maxLength={GROUP_LIMITS.rules}
              placeholder={t('groupCreate.rulesPlaceholder')}
              value={rules}
              onChange={(e) => {
                setRules(e.target.value)
                clearError('rules')
              }}
              aside={
                <span className={styles.counter}>
                  {rules.length} / {GROUP_LIMITS.rules}
                </span>
              }
              hint={t('groupCreate.rulesHint')}
              error={errorOf('rules')}
            />

            <div className={styles.field}>
              <label htmlFor={topicId} className={styles.label}>
                {t('groupCreate.topics')}
              </label>
              <div className={styles.topics}>
                {topics.map((topic) => (
                  <span key={topic} className={styles.topic}>
                    {topic}
                    <button
                      type="button"
                      className={styles.topicRemove}
                      aria-label={t('groupCreate.removeTopic', { topic })}
                      onClick={() => removeTopic(topic)}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                ))}
                {/* A full list keeps the box while it holds words that did not fit, with the reason. */}
                {(topics.length < GROUP_LIMITS.topics || topicDraft !== '') && (
                  <span className={`${styles.topicAdd} ${errors.topics ? styles.topicAddInvalid : ''}`}>
                    <Icon name="plus" size={14} />
                    <input
                      ref={topicInput}
                      id={topicId}
                      className={styles.topicInput}
                      value={topicDraft}
                      placeholder={t('groupCreate.addTopic')}
                      enterKeyHint="done"
                      autoComplete="off"
                      aria-invalid={errors.topics ? true : undefined}
                      aria-describedby={`${topicId}-hint${errors.topics ? ` ${topicId}-error` : ''}`}
                      onChange={changeTopicDraft}
                      onKeyDown={topicKey}
                      onBlur={() => normalizeTopic(topicDraft) !== '' && commitTopics([topicDraft])}
                    />
                  </span>
                )}
              </div>
              <p id={`${topicId}-hint`} className={styles.hint}>
                {t('groupCreate.topicsHint', { count: GROUP_LIMITS.topics })}
              </p>
              {errors.topics && (
                <p id={`${topicId}-error`} className={styles.error}>
                  {errorOf('topics')}
                </p>
              )}
            </div>

            <fieldset ref={joinFields} className={styles.fieldset}>
              <legend className={styles.legend}>{t('groupCreate.joinPolicy')}</legend>
              <div className={styles.choices}>
                {JOIN_POLICIES.map((policy) => (
                  <label key={policy} className={styles.choice}>
                    <input
                      type="radio"
                      name="joinPolicy"
                      checked={joinPolicy === policy}
                      onChange={() => setJoinPolicy(policy)}
                    />
                    <span>
                      <span className={styles.choiceLabel}>
                        <Icon name={JOIN_ICON[policy]} size={16} />
                        {t(`groupCreate.join.${policy}.label`)}
                      </span>
                      <span className={styles.choiceHint}>{t(`groupCreate.join.${policy}.hint`)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>{t('groupCreate.postPolicy')}</legend>
              <div className={styles.choices}>
                {POST_POLICIES.map((policy) => (
                  <label key={policy} className={styles.choice}>
                    <input
                      type="radio"
                      name="postPolicy"
                      checked={postPolicy === policy}
                      onChange={() => setPostPolicy(policy)}
                    />
                    <span>
                      <span className={styles.choiceLabel}>{t(`groupCreate.post.${policy}.label`)}</span>
                      <span className={styles.choiceHint}>{t(`groupCreate.post.${policy}.hint`)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {group && (
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>{t('groupSettings.personas')}</legend>
                <label className={styles.choice}>
                  <input type="checkbox" checked={personasAllowed} onChange={(e) => setPersonasAllowed(e.target.checked)} />
                  <span>
                    <span className={styles.choiceLabel}>{t('groupSettings.personasAllow')}</span>
                    <span className={styles.choiceHint}>{t('groupSettings.personasAllowHint')}</span>
                  </span>
                </label>
              </fieldset>
            )}

            {group && (
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>{t('groupSettings.asGroup')}</legend>
                <label className={styles.choice}>
                  <input type="checkbox" checked={membersWriteAsGroup} onChange={(e) => setMembersWriteAsGroup(e.target.checked)} />
                  <span>
                    <span className={styles.choiceLabel}>{t('groupSettings.membersWriteAsGroup')}</span>
                    <span className={styles.choiceHint}>{t('groupSettings.membersWriteAsGroupHint')}</span>
                  </span>
                </label>
              </fieldset>
            )}

            {group && (
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>{t('groupSettings.membersList')}</legend>
                <label className={styles.choice}>
                  <input type="checkbox" checked={membersHidden} onChange={(e) => setMembersHidden(e.target.checked)} />
                  <span>
                    <span className={styles.choiceLabel}>{t('groupSettings.membersHidden')}</span>
                    <span className={styles.choiceHint}>{t('groupSettings.membersHiddenHint')}</span>
                  </span>
                </label>
              </fieldset>
            )}

            {group && (
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>{t('groupSettings.search')}</legend>
                <label className={styles.choice}>
                  <input type="checkbox" checked={hiddenFromSearch} onChange={(e) => setHiddenFromSearch(e.target.checked)} />
                  <span>
                    <span className={styles.choiceLabel}>{t('groupSettings.hiddenFromSearch')}</span>
                    <span className={styles.choiceHint}>{t('groupSettings.hiddenFromSearchHint')}</span>
                  </span>
                </label>
              </fieldset>
            )}

            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>{t('groupCreate.coverColor')}</legend>
              <div className={styles.swatches}>
                {ACCENTS.map((a) => (
                  <label key={a} className={styles.swatch}>
                    <input
                      type="radio"
                      name="accent"
                      className="visually-hidden"
                      checked={accent === a}
                      onChange={() => setAccent(a)}
                    />
                    <span className={styles.swatchColor} style={{ background: `var(--color-${ACCENT_TOKEN[a]})` }} aria-hidden="true" />
                    <span className={styles.swatchName}>{t(`colors.${ACCENT_NAME[a]}`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className={styles.fieldset}>
              <legend className={styles.legend}>{t('profile.pattern')}</legend>
              <div className={styles.patterns}>
                {COVER_PATTERNS.map((p) => (
                  <label key={p} className={styles.pattern}>
                    <input
                      type="radio"
                      name="coverPattern"
                      className="visually-hidden"
                      checked={coverPattern === p}
                      onChange={() => setCoverPattern(p)}
                    />
                    <span
                      className={`${cover.patterned} ${styles.patternTile}`}
                      data-pattern={p}
                      style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[accent]})` }}
                      aria-hidden="true"
                    />
                    <span className={styles.swatchName}>{t(`profile.patterns.${p}`)}</span>
                  </label>
                ))}
              </div>
              {!group && <p className={styles.hint}>{t('groupCreate.picturesLater')}</p>}
            </fieldset>

            {group && (
              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>{t('groupSettings.pictures')}</legend>
                <div className={styles.pictures}>
                  {(['avatar', 'cover'] as const).map((kind) => (
                    <div key={kind} className={styles.picture}>
                      <b>{t(`groupSettings.${kind}`)}</b>
                      <p className={styles.hint}>{t(`groupSettings.${kind}Hint`)}</p>
                      <div className={styles.pictureButtons}>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => (kind === 'avatar' ? avatarInput : coverInput).current?.click()}
                        >
                          {pictures[kind].url ? t('profileEdit.change') : t('profileEdit.upload')}
                        </Button>
                        {pictures[kind].url && (
                          <Button variant="secondary" size="sm" onClick={() => removePicture(kind)}>
                            {t('profileEdit.remove')}
                          </Button>
                        )}
                      </div>
                      {pictureError(kind) && (
                        <p role="alert" className={styles.error}>
                          {pictureError(kind)}
                        </p>
                      )}
                      <input
                        ref={kind === 'avatar' ? avatarInput : coverInput}
                        type="file"
                        accept={PICTURE_ACCEPT}
                        hidden
                        onChange={(e) => pickPicture(kind, e)}
                      />
                    </div>
                  ))}
                </div>
                {heic.reading && (
                  <p role="status" className={styles.hint}>
                    {t('composer.preparing')}
                  </p>
                )}
              </fieldset>
            )}
          </fieldset>

          {formError && (
            <p role="alert" className={styles.error}>
              {formError}
            </p>
          )}

          <div className={styles.actions}>
            <Link to={back} className={styles.cancel} {...leaving(busy)}>
              {t('groupCreate.cancel')}
            </Link>
            <Button type="submit" disabled={busy || heic.reading}>
              {group
                ? busy
                  ? t('groupSettings.saving')
                  : t('groupSettings.save')
                : busy
                  ? t('groupCreate.creating')
                  : t('groupCreate.submit')}
            </Button>
          </div>
        </Card>
      </main>

      <aside className={`${page.aside} ${styles.aside}`} aria-label={t('groupCreate.previewTitle')}>
        <Card padded={false} className={styles.preview}>
          <h2 className={styles.previewTitle}>{t('groupCreate.previewTitle')}</h2>
          <div
            className={`${cover.patterned} ${styles.previewCover}`}
            data-pattern={pictures.cover.url ? 'none' : coverPattern}
            style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[accent]})` }}
          >
            {pictures.cover.url && <img src={pictures.cover.url} alt="" className={styles.previewCoverImage} />}
          </div>
          <div className={styles.previewIdentity}>
            <Avatar
              initial={initialOf(shownName)}
              color={avatarColorOf(handle)}
              src={pictures.avatar.url ?? undefined}
              size={48}
              shape="square"
            />
            <div className={styles.previewNames}>
              <b className={styles.previewName}>{shownName}</b>
              <span className={styles.previewHandle}>{handle}</span>
            </div>
          </div>
          <p className={styles.previewMeta}>
            {t('group.members', { count: group?.counts.members ?? 1 })} · {t(`group.joinPolicy.${joinPolicy}`)}
          </p>
          {(topics.length > 0 || description.trim()) && (
            <div className={styles.previewBody}>
              {description.trim() && <p className={styles.previewDescription}>{description.trim()}</p>}
              {topics.length > 0 && (
                <ul className={styles.previewTopics}>
                  {topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
        {!group && (
          <Card>
            <CardTitle>{t('groupCreate.nextTitle')}</CardTitle>
            <p className={page.mutedText}>{t('groupCreate.nextBody')}</p>
          </Card>
        )}
      </aside>
    </div>
  )
}
