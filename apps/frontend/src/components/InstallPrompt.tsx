import { useEffect, useId, useRef } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import icon from '../assets/brand/icon.svg'
import { installApp, rememberChoice, useInstallOffer, type InstallKind } from '../lib/installPrompt'
import { Button } from './Button'
import styles from './InstallPrompt.module.css'

/**
 * Offers to install Pletyvo once, after signing in or signing up, and again
 * whenever the entry in Settings asks for it. Built on
 * <dialog>, like ConfirmDialog: focus stays inside and Escape counts as
 * "No, thanks". A click beside it does nothing, so the answer that's kept
 * for good is never a stray tap.
 */
export function InstallPrompt() {
  const kind = useInstallOffer()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const bodyId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (kind && !dialog.open) dialog.showModal()
    if (!kind && dialog.open) dialog.close()
  }, [kind])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault()
        rememberChoice('dismissed')
      }}
    >
      {kind && <Offer kind={kind} titleId={titleId} bodyId={bodyId} />}
    </dialog>
  )
}

/** We show how to add it (Safari); the other kinds open the browser's install dialog. */
type ManualKind = 'ios' | 'macSafari'
const isManual = (kind: InstallKind): kind is ManualKind => kind === 'ios' || kind === 'macSafari'

function Offer({ kind, titleId, bodyId }: { kind: InstallKind; titleId: string; bodyId: string }) {
  const { t } = useTranslation()

  return (
    <div className={styles.box}>
      <img src={icon} alt="" width={48} height={48} className={styles.icon} />
      <h2 id={titleId} className={styles.title}>
        {t(`install.${kind}.title`)}
      </h2>
      <div id={bodyId} className={styles.body}>
        <p>{t(`install.${kind}.text`)}</p>
        {kind === 'ios' && (
          <ol className={styles.steps}>
            <li>
              <Trans i18nKey="install.ios.step1" components={{ b: <b />, share: <ShareGlyph />, page: <PageMenuGlyph />, more: <MoreGlyph /> }} />
            </li>
            <li>
              <Trans i18nKey="install.ios.step2" components={{ b: <b /> }} />
            </li>
            <li>
              <Trans i18nKey="install.ios.step3" components={{ b: <b /> }} />
            </li>
          </ol>
        )}
        {kind === 'macSafari' && (
          <p>
            <Trans i18nKey="install.macSafari.step" components={{ b: <b /> }} />
          </p>
        )}
      </div>
      <div className={styles.buttons}>
        <Button variant="secondary" onClick={() => rememberChoice('dismissed')}>
          {t('install.noThanks')}
        </Button>
        {isManual(kind) ? (
          <Button onClick={() => rememberChoice('installed')} autoFocus>
            {t('install.done')}
          </Button>
        ) : (
          <Button onClick={() => void installApp()} autoFocus>
            {t(`install.${kind}.action`)}
          </Button>
        )}
      </div>
    </div>
  )
}

/** Safari's Share button: a box with an arrow up. */
function ShareGlyph() {
  return (
    <svg className={styles.glyph} viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" focusable="false">
      <path d="M12 3v12M8 7l4-4 4 4M7 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
  )
}

/** Safari's page menu in iOS 27, in the address bar: lines of text. */
function PageMenuGlyph() {
  return (
    <svg className={styles.glyph} viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" focusable="false">
      <path d="M4 7h16M4 12h16M4 17h10" />
    </svg>
  )
}

/** Safari's "more" button in iOS 26: three dots. */
function MoreGlyph() {
  return (
    <svg className={styles.glyph} viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" focusable="false">
      <circle cx="5.5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="18.5" cy="12" r="1" />
    </svg>
  )
}
