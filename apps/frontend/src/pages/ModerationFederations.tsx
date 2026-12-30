import { errorText } from '@pletyvo/api-client/api'
import { BLOCKED_DOMAINS_PATH, blockDomain, unblockDomain } from '@pletyvo/core/federationBlocks'
import { usePaged } from '@pletyvo/core/usePaged'
import type { BlockedDomain } from '@pletyvo/types'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { LoadState } from '../components/LoadState'
import { TextField } from '../components/TextField'
import page from './Page.module.css'
import list from './ModerationPage.module.css'
import styles from './ModerationFederations.module.css'

const PAGE_SIZE = 20

/**
 * The Federations tab of the Moderation page: servers this one doesn't talk
 * to, by domain. A rule covers its domain and every address under it
 * (`ru`: every server in .ru); adding one applies at once, and unblocking
 * asks first. The server checks that the user is an administrator.
 */
export function ModerationFederations() {
  const { t, i18n } = useTranslation()
  const [typed, setTyped] = useState('')
  const [formError, setFormError] = useState('')
  const [blocking, setBlocking] = useState(false)
  const [error, setError] = useState('')
  const [unblocking, setUnblocking] = useState<BlockedDomain | null>(null)
  /** The rules being unblocked: one request at a time each. */
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const rules = usePaged<BlockedDomain>(BLOCKED_DOMAINS_PATH, PAGE_SIZE, (rule) => rule.domain)
  /** The list as last rendered: an unblock that ends after the list was read again changes that one. */
  const latest = useRef(rules)
  useEffect(() => {
    latest.current = rules
  })

  async function block(event: FormEvent) {
    event.preventDefault()
    const submitted = typed
    const domain = submitted.trim()
    if (!domain) return
    setBlocking(true)
    setFormError('')
    try {
      await blockDomain(domain)
      // Another domain typed meanwhile stays.
      setTyped((now) => (now === submitted ? '' : now))
      // Read again: the rule takes its place in the order of domains.
      rules.retry()
    } catch (failure) {
      setFormError(errorText(failure))
    } finally {
      setBlocking(false)
    }
  }

  async function unblock(rule: BlockedDomain) {
    setError('')
    setPending((domains) => new Set(domains).add(rule.domain))
    try {
      await unblockDomain(rule.domain)
      latest.current.remove((each) => each.domain === rule.domain)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setPending((domains) => {
        const rest = new Set(domains)
        rest.delete(rule.domain)
        return rest
      })
    }
  }

  const added = (iso: string) => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(iso))

  return (
    <>
      <Card>
        <form className={styles.form} onSubmit={(event) => void block(event)}>
          <TextField
            label={t('moderation.federations.domainLabel')}
            placeholder={t('moderation.federations.placeholder')}
            hint={t('moderation.federations.hint')}
            error={formError || undefined}
            value={typed}
            maxLength={300}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => {
              setTyped(event.target.value)
              setFormError('')
            }}
          />
          <Button type="submit" className={styles.submit} disabled={blocking || !typed.trim()}>
            {t('moderation.federations.block')}
          </Button>
        </form>
      </Card>
      {error && (
        <p role="alert" className={list.error}>
          {error}
        </p>
      )}
      {rules.status !== 'ready' ? (
        <LoadState
          failed={rules.status === 'failed'}
          message={rules.status === 'failed' ? errorText(rules.error) : undefined}
          onRetry={rules.retry}
        />
      ) : rules.items.length === 0 ? (
        <Card>
          <p className={page.mutedText}>{t('moderation.federations.empty')}</p>
        </Card>
      ) : (
        <Card padded={false}>
          <ul className={list.list} aria-label={t('moderation.federations.listLabel')} aria-busy={rules.stale || undefined}>
            {rules.items.map((rule) => {
              const busy = pending.has(rule.domain)
              return (
                <li key={rule.domain} className={list.row} aria-busy={busy || undefined}>
                  <div className={list.info}>
                    <div className={styles.names}>
                      <strong className={styles.domain}>{rule.unicodeDomain}</strong>
                      {rule.unicodeDomain !== rule.domain && <span className={styles.ascii}>{rule.domain}</span>}
                    </div>
                    <div className={list.sub}>{t('moderation.federations.added', { date: added(rule.createdAt) })}</div>
                  </div>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => setUnblocking(rule)}>
                    {t('moderation.federations.unblock')}
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {rules.status === 'ready' && rules.more === 'failed' && (
        <p role="alert" className={list.error}>
          {t('app.errors.unexpected')}
        </p>
      )}
      {rules.status === 'ready' && !rules.stale && rules.more !== 'done' && (
        <Button variant="secondary" className={list.more} disabled={rules.more === 'loading'} onClick={rules.loadMore}>
          {t('moderation.more')}
        </Button>
      )}

      <ConfirmDialog
        open={unblocking !== null}
        tone="default"
        title={t('moderation.federations.unblockTitle', { domain: unblocking?.unicodeDomain ?? '' })}
        confirmLabel={t('moderation.federations.unblock')}
        onConfirm={() => {
          const rule = unblocking
          setUnblocking(null)
          if (rule) void unblock(rule)
        }}
        onCancel={() => setUnblocking(null)}
      >
        <p>{t('moderation.federations.unblockBody')}</p>
      </ConfirmDialog>
    </>
  )
}
