import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import styles from './LoadState.module.css'

/** A page's place while its data loads, or the way back when it couldn't. */
export function LoadState({ failed, message, onRetry }: { failed: boolean; message?: string; onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div className={styles.state} role={failed ? 'alert' : 'status'} aria-busy={!failed}>
      {failed ? (
        <>
          <p>{message ?? t('app.errors.network')}</p>
          <Button variant="secondary" onClick={onRetry}>
            {t('app.retry')}
          </Button>
        </>
      ) : (
        <p className={styles.muted}>{t('app.loading')}</p>
      )}
    </div>
  )
}
