import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigationType } from 'react-router'
import { reloadAfterNavigation, reloadForUpdate, useUpdateReady } from '../lib/appUpdate'
import { Button } from './Button'
import styles from './UpdateNotice.module.css'

/**
 * Says a new version is ready, with a button to load it now (lib/appUpdate.ts).
 * Not a dialog: it takes no focus and blocks nothing, and the status is read
 * out once, politely. Rendered once, inside the router, on every page.
 */
export function UpdateNotice() {
  const { t } = useTranslation()
  const ready = useUpdateReady()
  const { pathname } = useLocation()
  const navigationType = useNavigationType()
  const lastPath = useRef(pathname)

  // The next page loads on the new version. A replace is the page changing
  // its own address (search does as you type), so it waits for a real move.
  // So does a push to the same path (a menu item or a notification for the
  // page already open): the page stays mounted, with whatever is typed in it.
  useEffect(() => {
    if (pathname === lastPath.current) return
    lastPath.current = pathname
    if (navigationType !== 'REPLACE') reloadAfterNavigation()
  }, [pathname, navigationType])

  // The status stays in the page, empty, so screen readers hear it when it fills.
  return (
    <div className={ready ? styles.notice : 'visually-hidden'}>
      <p role="status" className={styles.text}>
        {ready ? t('app.update.ready') : ''}
      </p>
      {ready && (
        <Button size="sm" onClick={reloadForUpdate}>
          {t('app.update.reload')}
        </Button>
      )}
    </div>
  )
}
