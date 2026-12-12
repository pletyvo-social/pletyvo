import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import cover from '../components/CoverPattern.module.css'
import { Icon, type IconName } from '../components/Icon'
import { TextAreaField } from '../components/TextAreaField'
import { TextField } from '../components/TextField'
import { ApiError } from '../lib/api'
import {
  cleanSlug,
  createGroup,
  GROUP_LIMITS,
  isValidTopic,
  JOIN_POLICIES,
  normalizeTopic,
  POST_POLICIES,
  type PostPolicy,
  SLUG_PATTERN,
  suggestSlug,
} from '../lib/groups'
import { ACCENT_TOKEN, ACCENTS, type Accent, COVER_PATTERNS, type CoverPattern, initialOf, useMyProfile } from '../lib/myProfile'
import { avatarColorOf, type JoinPolicy, serverOf } from '../lib/views'
import page from './Page.module.css'
import styles from './CreateGroupPage.module.css'

const ACCENT_NAME = { sand: 'sand', oak: 'oak', grey_wood: 'greyWood', beige: 'beige' } as const
const JOIN_ICON: Record<JoinPolicy, IconName> = { open: 'globe', request: 'shield', invite: 'lock' }

type Field = 'name' | 'slug' | 'description' | 'topics'
/** Problems by field: a key under groupCreate.errors, or the server's own words. */
type Errors = Partial<Record<Field, { key?: string; server?: string }>>

/** `/groups/new`: the form for a new group, with a preview of how others will see it. */
export function CreateGroupPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const host = serverOf(profile.handle) ?? ''
  const topicId = useId()
  const topicInput = useRef<HTMLInputElement>(null)

  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  // The slug follows the name until the person types one of their own.
  const [slugEdited, setSlugEdited] = useState(false)
  const [description, setDescription] = useState('')
  const [topics, setTopics] = useState<string[]>([])
  const [topicDraft, setTopicDraft] = useState('')
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>('open')
  const [postPolicy, setPostPolicy] = useState<PostPolicy>('members')
  const [accent, setAccent] = useState<Accent>('oak')
  const [coverPattern, setCoverPattern] = useState<CoverPattern>('weave')
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  const errorOf = (field: Field) => {
    const e = errors[field]
    return e && (e.server ?? t(`groupCreate.errors.${e.key}` as 'groupCreate.errors.nameRequired'))
  }
  const clearError = (field: Field) => setErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev))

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

  /** Adds what is typed as a topic; false when it can't be one. */
  function addTopic(): boolean {
    const topic = normalizeTopic(topicDraft)
    if (topic === '') return true
    if (!isValidTopic(topic)) {
      setErrors((prev) => ({ ...prev, topics: { key: 'topicFormat' } }))
      return false
    }
    if (!topics.includes(topic)) {
      if (topics.length >= GROUP_LIMITS.topics) {
        setErrors((prev) => ({ ...prev, topics: { key: 'topicsMax' } }))
        return false
      }
      setTopics([...topics, topic])
    }
    setTopicDraft('')
    clearError('topics')
    return true
  }

  function removeTopic(topic: string) {
    setTopics(topics.filter((t) => t !== topic))
    clearError('topics')
    topicInput.current?.focus()
  }

  function topicKey(e: KeyboardEvent<HTMLInputElement>) {
    // While an input method is composing, Enter picks a candidate: leave it alone.
    if (e.nativeEvent.isComposing) return
    // Enter adds the topic rather than sending the whole form.
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      addTopic()
    }
  }

  function check(): Errors {
    const found: Errors = {}
    if (name.trim() === '') found.name = { key: 'nameRequired' }
    if (slug.length < GROUP_LIMITS.slugMin) found.slug = { key: slug === '' ? 'slugRequired' : 'slugShort' }
    else if (!SLUG_PATTERN.test(slug)) found.slug = { key: 'slugFormat' }
    return found
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    // A topic still in the box counts, as long as it is one.
    const pending = normalizeTopic(topicDraft)
    let allTopics = topics
    if (pending) {
      if (!addTopic()) return
      if (!topics.includes(pending)) allTopics = [...topics, pending]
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
      const group = await createGroup({
        slug,
        name: name.trim(),
        description: description.trim() || undefined,
        topics: allTopics.slice(0, GROUP_LIMITS.topics),
        joinPolicy,
        postPolicy,
        accent,
        coverPattern,
      })
      navigate(`/g/${group.slug}`, { replace: true })
    } catch (failure) {
      setBusy(false)
      showError(failure)
    }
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
        if (['name', 'slug', 'description', 'topics'].includes(field)) found[field] ??= { server: issue.message }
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
  const handle = `@${slug || t('groupCreate.slugPlaceholder')}@${host}`

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <div className={styles.heading}>
          <Link to="/groups" className={styles.back}>
            <Icon name="chevronLeft" size={16} />
            {t('groupCreate.back')}
          </Link>
          <h1 className={styles.title}>{t('groupCreate.title')}</h1>
        </div>

        <Card as="form" className={styles.form} onSubmit={(e: FormEvent) => void submit(e)} noValidate aria-busy={busy || undefined}>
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
              {topics.length < GROUP_LIMITS.topics && (
                <span className={`${styles.topicAdd} ${errors.topics ? styles.topicAddInvalid : ''}`}>
                  <Icon name="plus" size={14} />
                  <input
                    ref={topicInput}
                    id={topicId}
                    className={styles.topicInput}
                    value={topicDraft}
                    maxLength={GROUP_LIMITS.topicLength + 1}
                    placeholder={t('groupCreate.addTopic')}
                    enterKeyHint="done"
                    autoComplete="off"
                    aria-invalid={errors.topics ? true : undefined}
                    aria-describedby={`${topicId}-hint${errors.topics ? ` ${topicId}-error` : ''}`}
                    onChange={(e) => {
                      setTopicDraft(e.target.value)
                      clearError('topics')
                    }}
                    onKeyDown={topicKey}
                    onBlur={() => addTopic()}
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

          <fieldset className={styles.fieldset}>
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
            <p className={styles.hint}>{t('groupCreate.picturesLater')}</p>
          </fieldset>

          {formError && (
            <p role="alert" className={styles.error}>
              {formError}
            </p>
          )}

          <div className={styles.actions}>
            <Link to="/groups" className={styles.cancel}>
              {t('groupCreate.cancel')}
            </Link>
            <Button type="submit" disabled={busy}>
              {busy ? t('groupCreate.creating') : t('groupCreate.submit')}
            </Button>
          </div>
        </Card>
      </main>

      <aside className={`${page.aside} ${styles.aside}`} aria-label={t('groupCreate.previewTitle')}>
        <Card padded={false} className={styles.preview}>
          <h2 className={styles.previewTitle}>{t('groupCreate.previewTitle')}</h2>
          <div
            className={`${cover.patterned} ${styles.previewCover}`}
            data-pattern={coverPattern}
            style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[accent]})` }}
          />
          <div className={styles.previewIdentity}>
            <Avatar initial={initialOf(shownName)} color={avatarColorOf(handle)} size={48} shape="square" />
            <div className={styles.previewNames}>
              <b className={styles.previewName}>{shownName}</b>
              <span className={styles.previewHandle}>{handle}</span>
            </div>
          </div>
          <p className={styles.previewMeta}>
            {t('group.members', { count: 1 })} · {t(`group.joinPolicy.${joinPolicy}`)}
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
        <Card>
          <CardTitle>{t('groupCreate.nextTitle')}</CardTitle>
          <p className={page.mutedText}>{t('groupCreate.nextBody')}</p>
        </Card>
      </aside>
    </div>
  )
}
