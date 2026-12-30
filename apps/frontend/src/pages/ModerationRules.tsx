import { errorText } from '@pletyvo/api-client/api'
import { saveRulesDraft, setRulesDraft, useRulesEdit } from '@pletyvo/core/rulesDraft'
import { parseRules, SERVER_RULE_MAX_LENGTH, SERVER_RULES_MAX } from '@pletyvo/core/serverRules'
import { useResource } from '@pletyvo/core/useResource'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { LoadState } from '../components/LoadState'
import { RulesList } from '../components/RulesList'
import { TextAreaField } from '../components/TextAreaField'
import page from './Page.module.css'
import styles from './ModerationRules.module.css'

/** How long the typing pauses before what is wrong with it is read out. */
const READ_OUT_DELAY_MS = 1000

const same = (a: string[], b: string[]) => a.length === b.length && a.every((rule, n) => rule === b[n])

/**
 * The Rules tab of the Moderation page: the server's rules, typed one a
 * line and shown below as people read them when they sign up. Saving
 * publishes them at once. What isn't saved waits while the rest of the app
 * is open, and a save goes on (`rulesDraft`). The server checks that the
 * user is an administrator.
 */
export function ModerationRules() {
  const { t } = useTranslation()
  const { loaded, retry } = useResource<{ rules: string[] }>('/instance')
  const { draft, saving, error, stored } = useRulesEdit()
  const form = useRef<HTMLFormElement>(null)
  const [removing, setRemoving] = useState(false)

  const published = loaded.status === 'ready' ? (stored ?? loaded.data.rules) : null
  const text = draft?.text ?? published?.join('\n') ?? ''
  // Published ones as they are: only what is typed is tidied.
  const rules = draft ? parseRules(draft.text) : (published ?? [])
  const dirty = published !== null && !same(rules, published)

  const long = rules.findIndex((rule) => rule.length > SERVER_RULE_MAX_LENGTH)
  const invalid =
    rules.length > SERVER_RULES_MAX
      ? t('moderation.rules.tooMany', { max: SERVER_RULES_MAX, total: rules.length })
      : long !== -1
        ? t('moderation.rules.tooLong', { n: long + 1, length: rules[long].length, max: SERVER_RULE_MAX_LENGTH })
        : ''
  const readOut = useSettled(invalid)

  if (published === null)
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={retry}
      />
    )

  const focusField = () => form.current?.querySelector('textarea')?.focus()

  function type(next: string | null) {
    setRulesDraft(next === null ? null : { text: next, changed: !same(parseRules(next), published ?? []) })
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!dirty || saving) return
    // The message is tied to the field: it's read there, and what is wrong is there.
    if (invalid) focusField()
    else if (rules.length === 0) setRemoving(true)
    else void saveRulesDraft(rules)
  }

  return (
    <>
      <Card>
        <p className={page.mutedText}>{t('moderation.rules.intro')}</p>
        <form ref={form} className={styles.form} onSubmit={submit} aria-busy={saving || undefined}>
          <TextAreaField
            label={t('moderation.rules.label')}
            hint={t('moderation.rules.hint', { max: SERVER_RULE_MAX_LENGTH })}
            placeholder={t('moderation.rules.placeholder')}
            error={invalid || undefined}
            rows={10}
            value={text}
            readOnly={saving}
            onChange={(event) => type(event.target.value)}
            aside={
              <span className={styles.counter}>
                {rules.length} / {SERVER_RULES_MAX}
              </span>
            }
          />
          <p className="visually-hidden" role="status">
            {readOut}
          </p>
          {error !== null && (
            <p role="alert" className={styles.error}>
              {errorText(error)}
            </p>
          )}
          <div className={styles.actions}>
            <span className={styles.status} role="status">
              {saving ? t('moderation.rules.saving') : dirty ? t('moderation.rules.unsaved') : stored ? t('moderation.rules.saved') : ''}
            </span>
            {dirty && (
              <Button
                variant="secondary"
                disabled={saving}
                onClick={(event) => {
                  type(null)
                  // This button goes: from the keyboard (no pointer, `detail` 0) the focus moves on to the field.
                  // After a tap it doesn't, which would open the phone's keyboard.
                  if (event.detail === 0) focusField()
                }}
              >
                {t('moderation.rules.undo')}
              </Button>
            )}
            {/* Not `disabled`: that drops the focus from it as soon as it is pressed. */}
            <Button type="submit" className={styles.save} aria-disabled={!dirty || Boolean(invalid) || saving}>
              {t('moderation.rules.save')}
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        <CardTitle>{t(dirty ? 'moderation.rules.previewUnsaved' : 'moderation.rules.preview')}</CardTitle>
        {rules.length > 0 ? <RulesList rules={rules} /> : <p className={page.mutedText}>{t('moderation.rules.none')}</p>}
      </Card>

      <ConfirmDialog
        open={removing}
        title={t('moderation.rules.removeTitle')}
        confirmLabel={t('moderation.rules.remove')}
        onConfirm={() => {
          setRemoving(false)
          void saveRulesDraft(rules)
        }}
        onCancel={() => setRemoving(false)}
      >
        <p>{t('moderation.rules.removeBody')}</p>
      </ConfirmDialog>
    </>
  )
}

/** `text` once it has stayed the same for a while: a message about what is being typed isn't read out at every letter. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), READ_OUT_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text])
  return settled === text ? settled : ''
}
