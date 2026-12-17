import { type MouseEvent, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { isAppPage, openPage } from '../../lib/appPages'
import { messageHtml } from '../../lib/messages/markdown'
import styles from './Messages.module.css'

/**
 * A message's text, with its Markdown. A link to this server opens in the
 * app. A link anywhere else opens only after a dialog that shows its whole
 * address: in Markdown, the text of a link can name one site and lead to another.
 */
export function MessageText({ text }: { text: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const html = useMemo(() => messageHtml(text), [text])
  const [leaving, setLeaving] = useState<URL | null>(null)

  function follow(e: MouseEvent<HTMLDivElement>) {
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!link || !e.currentTarget.contains(link)) return
    const url = new URL(link.href)
    if (url.origin === location.origin) {
      // Ctrl, Shift or a middle click: the browser's own new tab or window, of this app.
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      if (isAppPage(url.pathname)) navigate(url.pathname + url.search + url.hash)
      else openPage(url.href)
      return
    }
    e.preventDefault()
    setLeaving(url)
  }

  return (
    <>
      <div
        className={styles.text}
        onClick={follow}
        onAuxClick={(e) => e.button === 1 && follow(e)}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <ConfirmDialog
        open={leaving !== null}
        tone="default"
        title={t('messages.link.title')}
        confirmLabel={t('messages.link.open')}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) window.open(leaving.href, '_blank', 'noopener,noreferrer')
          setLeaving(null)
        }}
      >
        <p>{t('messages.link.body', { server: location.host })}</p>
        {/* The site on its own: a name before an @ in the address can't pass for it. */}
        <p className={styles.linkHost} data-host="">
          {leaving?.host}
        </p>
        <p>{t('messages.link.address')}</p>
        {/* As the browser will go: a host in another script stays in punycode, so a look-alike shows. */}
        <p className={styles.linkAddress} data-address="" tabIndex={0}>
          {leaving?.href}
        </p>
      </ConfirmDialog>
    </>
  )
}
