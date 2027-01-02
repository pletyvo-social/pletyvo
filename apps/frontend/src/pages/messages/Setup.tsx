import {
  type E2eeState,
  loadE2ee,
  recoverWith,
  recoveryKeySaved,
  setUpMessages,
  startOver,
} from '@pletyvo/core/e2ee/account'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { E2eeError } from '@pletyvo/e2ee'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/Button'
import { Card } from '../../components/Card'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { TextAreaField } from '../../components/TextAreaField'
import { TextField } from '../../components/TextField'
import styles from './Setup.module.css'

/*
 * Turning encrypted messages on, and the steps around the recovery key.
 * The design has no screens for these: they follow its cards and texts.
 */

/** "Step 1 of 3" above a card's title. */
export function StepLabel({ step, total }: { step: number; total: number }) {
  const { t } = useTranslation()
  return <p className={styles.step}>{t('messages.step', { step, total })}</p>
}

/** The first step: what turning messages on means, in plain words, and the button. */
export function TurnOnMessages() {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const points = [
    ['lock', t('messages.setup.pointPrivate')],
    ['shield', t('messages.setup.pointQuantum')],
    ['key', t('messages.setup.pointRecovery')],
    ['eye', t('messages.setup.pointMetadata')],
  ] as const
  return (
    <Card className={styles.card}>
      <span className={styles.icon} aria-hidden="true">
        <Icon name="lock" size={28} />
      </span>
      <StepLabel step={1} total={3} />
      <h1 className={styles.title}>{t('messages.setup.title')}</h1>
      <p>{t('messages.setup.what')}</p>
      <ul className={styles.points}>
        {points.map(([icon, text]) => (
          <li key={icon}>
            <Icon name={icon} size={20} />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {messagingErrorText(error)}
        </p>
      )}
      <Button
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setError(null)
          setUpMessages()
            .catch(setError)
            .finally(() => setBusy(false))
        }}
      >
        {busy ? t('messages.setup.making') : t('messages.setup.turnOn')}
      </Button>
      <details className={styles.how}>
        <summary>{t('messages.setup.how.title')}</summary>
        <p>{t('messages.setup.how.keys')}</p>
        <p>{t('messages.setup.how.algorithms')}</p>
        <p>{t('messages.setup.how.recovery')}</p>
        <p>{t('messages.setup.how.limits')}</p>
      </details>
    </Card>
  )
}

/** Case, spaces and lookalikes don't matter, as in `parseRecoveryKey`. */
const normal = (text: string) => text.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0')

/** Two different groups of the 14 to type back: the same for the same key. */
function askedGroups(key: string): [number, number] {
  let hash = 0
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0
  const first = Math.abs(hash) % 14
  const second = (first + 3 + (Math.abs(hash >> 8) % 10)) % 14
  return first < second ? [first, second] : [second, first]
}

/** A new recovery key, shown once, then two of its groups typed back. */
export function RecoveryKeyCard({ state }: { state: Extract<E2eeState, { status: 'confirm' }> }) {
  const { t } = useTranslation()
  const groups = state.recoveryKey.split('-')
  const asked = useMemo(() => askedGroups(state.recoveryKey), [state.recoveryKey])
  const [step, setStep] = useState<'show' | 'check'>('show')
  const [typed, setTyped] = useState(['', ''])
  const [wrong, setWrong] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const mismatchId = useId()

  const download = () => {
    const text = `${t('messages.recovery.fileHeader')}\n\n${state.recoveryKey}\n`
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'pletyvo-recovery-key.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  // From Settings there is no "turn on" step before the key.
  const [showStep, checkStep, total] = state.reason === 'setup' ? [2, 3, 3] : [1, 2, 2]

  return (
    <Card className={styles.card}>
      <span className={styles.icon} aria-hidden="true">
        <Icon name="shield" size={28} />
      </span>
      {step === 'show' ? (
        <>
          <StepLabel step={showStep} total={total} />
          <h1 className={styles.title}>{t(`messages.recovery.title.${state.reason}`)}</h1>
          <p>{t(`messages.recovery.intro.${state.reason}`)}</p>
          <p className={styles.key} aria-label={t('messages.recovery.keyLabel')}>
            {groups.map((group, i) => (
              <span key={i} className={styles.group}>
                {group}
              </span>
            ))}
          </p>
          <div className={styles.where}>
            <h2 className={styles.whereTitle}>{t('messages.recovery.whereTitle')}</h2>
            <ul className={styles.points}>
              <li>
                <Icon name="check" size={20} />
                <span>{t('messages.recovery.whereManager')}</span>
              </li>
              <li>
                <Icon name="check" size={20} />
                <span>{t('messages.recovery.wherePaper')}</span>
              </li>
              <li className={styles.not}>
                <Icon name="close" size={20} />
                <span>{t('messages.recovery.whereNot')}</span>
              </li>
            </ul>
          </div>
          <p className={styles.note}>{t('messages.recovery.warning')}</p>
          <div className={styles.row}>
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(state.recoveryKey)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false))
              }}
            >
              <Icon name="copy" size={18} />
              {copied ? t('messages.recovery.copied') : t('messages.recovery.copy')}
            </Button>
            <Button variant="secondary" onClick={download}>
              <Icon name="download" size={18} />
              {t('messages.recovery.download')}
            </Button>
          </div>
          <Button onClick={() => setStep('check')}>{t('messages.recovery.saved')}</Button>
        </>
      ) : (
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault()
            const right = asked.every((index, i) => normal(typed[i]) === groups[index])
            setWrong(!right)
            if (!right) return
            setError(null)
            recoveryKeySaved().catch(setError)
          }}
        >
          <StepLabel step={checkStep} total={total} />
          <h1 className={styles.title}>{t('messages.recovery.checkTitle')}</h1>
          <p>{t('messages.recovery.checkIntro')}</p>
          <div className={styles.checkGrid}>
            {groups.map((_, index) => {
              const i = asked.indexOf(index)
              return i === -1 ? (
                <span key={index} data-slot className={styles.slot} aria-hidden="true">
                  <span className={styles.slotNumber}>{index + 1}</span>
                  <span className={styles.dots}>••••</span>
                </span>
              ) : (
                <TextField
                  key={index}
                  data-slot
                  className={styles.slotField}
                  label={t('messages.recovery.group', { number: index + 1 })}
                  value={typed[i]}
                  autoComplete="off"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={6}
                  onChange={(e) => setTyped((now) => now.map((v, j) => (j === i ? e.target.value : v)))}
                  invalid={wrong}
                  aria-describedby={wrong ? mismatchId : undefined}
                />
              )
            })}
          </div>
          {wrong && (
            <p id={mismatchId} role="alert" className={styles.error}>
              {t('messages.recovery.mismatch')}
            </p>
          )}
          {error !== null && (
            <p role="alert" className={styles.error}>
              {messagingErrorText(error)}
            </p>
          )}
          <div className={styles.row}>
            <Button type="submit">{t('messages.recovery.check')}</Button>
            <Button variant="secondary" onClick={() => setStep('show')}>
              {t('messages.recovery.showAgain')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  )
}

/** Another tab shows a new recovery key: it is confirmed there. */
export function ConfirmElsewhere() {
  const { t } = useTranslation()
  return (
    <Card className={styles.card}>
      <h1 className={styles.title}>{t('messages.recovery.elsewhereTitle')}</h1>
      <p>{t('messages.recovery.elsewhere')}</p>
      <Button variant="secondary" onClick={() => void loadE2ee()}>
        {t('messages.recovery.checkAgain')}
      </Button>
    </Card>
  )
}

/** A new device: the recovery key opens the messages here. */
export function RecoveryEntry({ state }: { state: Extract<E2eeState, { status: 'locked' }> }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [resetOpen, setResetOpen] = useState(false)

  const problem =
    error instanceof E2eeError && error.code === 'recovery_key_invalid'
      ? t('messages.unlock.invalid')
      : error instanceof E2eeError && error.code === 'recovery_key_wrong'
        ? t('messages.unlock.wrong')
        : error !== null
          ? messagingErrorText(error)
          : undefined

  return (
    <Card className={styles.card}>
      <span className={styles.icon} aria-hidden="true">
        <Icon name="lock" size={28} />
      </span>
      <h1 className={styles.title}>{t('messages.unlock.title')}</h1>
      {state.tookOver && <p className={styles.note}>{t('messages.unlock.tookOver')}</p>}
      {state.replaced && <p className={styles.note}>{t('messages.unlock.replaced')}</p>}
      <p>{t('messages.unlock.intro')}</p>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          recoverWith(text)
            .catch(setError)
            .finally(() => setBusy(false))
        }}
      >
        <TextAreaField
          label={t('messages.unlock.label')}
          rows={3}
          value={text}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className={styles.keyField}
          onChange={(e) => setText(e.target.value)}
          error={problem}
        />
        <Button type="submit" disabled={busy || text.trim() === ''}>
          {busy ? t('messages.unlock.opening') : t('messages.unlock.open')}
        </Button>
      </form>
      <div className={styles.lost}>
        <p className={styles.muted}>{t('messages.unlock.lost')}</p>
        <Button variant="secondary" onClick={() => setResetOpen(true)}>
          {t('messages.reset.button')}
        </Button>
      </div>
      <StartOverDialog open={resetOpen} onClose={() => setResetOpen(false)} />
    </Card>
  )
}

/** The warning before starting over with new keys. */
export function StartOverDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [error, setError] = useState<unknown>(null)
  return (
    <ConfirmDialog
      open={open}
      title={t('messages.reset.title')}
      confirmLabel={t('messages.reset.confirm')}
      onCancel={() => {
        setError(null)
        onClose()
      }}
      onConfirm={() => {
        setError(null)
        startOver()
          .then(onClose)
          .catch(setError)
      }}
    >
      <p>{t('messages.reset.lostHistory')}</p>
      <p>{t('messages.reset.othersWarned')}</p>
      <p>{t('messages.reset.groups')}</p>
      <p>{t('messages.reset.recoveryInstead')}</p>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {messagingErrorText(error)}
        </p>
      )}
    </ConfirmDialog>
  )
}
