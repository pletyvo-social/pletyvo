import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { api, errorText } from '../lib/api'
import { useMyProfile } from '../lib/myProfile'
import { useResource } from '../lib/useResource'
import { readRecent, recentStickers, rememberSticker, stickerImage, type Sticker, type StickerRef, type Pack, type Packs } from '../lib/stickers'
import { Button } from './Button'
import { EmojiGrid } from './EmojiGrid'
import styles from './Stickers.module.css'

export function Sheet({ children, close, anchor, title }: { children: ReactNode; close: () => void; anchor?: DOMRect; title: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { t } = useTranslation()
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    const position = () => {
      if (!anchor) return
      if (window.innerWidth < 600) {
        el.style.left = el.style.top = el.style.margin = ''
        return
      }
      const rect = el.getBoundingClientRect()
      el.style.margin = '0'
      el.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - rect.width - 12)) + 'px'
      el.style.top =
        Math.max(
          8,
          anchor.top > rect.height + 12 ? anchor.top - rect.height - 8 : Math.min(anchor.bottom + 8, window.innerHeight - rect.height - 12),
        ) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
      el.close()
    }
  }, [anchor])
  return createPortal(
    <dialog
      className={styles.sheet}
      data-picker={!!anchor}
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === dialog.current) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className={styles.body}>
        <div className={styles.heading}>
          <h2>{title}</h2>
          <button type="button" aria-label={t('stickers.close')} onClick={close}>
            ×
          </button>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

const TAB_KEY = 'picker-tab'
type PickerTab = 'emoji' | 'stickers'

/** The tab the picker opened on last, of those it has now. */
function lastTab(tabs: PickerTab[]): PickerTab {
  try {
    const saved = localStorage.getItem(TAB_KEY)
    return tabs.find((tab) => tab === saved) ?? tabs[0]
  } catch {
    return tabs[0]
  }
}

/**
 * The button beside a field that opens emoji and stickers, each on its tab
 * when both are given (`onEmoji`, `onPick`), the last one used first. An
 * emoji goes into the field and the picker stays open; a sticker is sent,
 * and closes it.
 */
export function StickerPicker({
  disabled,
  onPick,
  onEmoji,
  warn = false,
  className,
}: {
  disabled?: boolean
  onPick?: (s: Sticker) => void
  onEmoji?: (emoji: string) => void
  warn?: boolean
  /** On the button, with its own. */
  className?: string
}) {
  const { t } = useTranslation()
  const [panel, setPanel] = useState<{ anchor: DOMRect; dock: Element | null }>()
  if (disabled && panel) setPanel(undefined)
  const { anchor, dock } = panel ?? {}
  const trigger = useRef<HTMLButtonElement>(null)
  const tabs: PickerTab[] = [...(onEmoji ? (['emoji'] as const) : []), ...(onPick ? (['stickers'] as const) : [])]
  const [chosen, setChosen] = useState<PickerTab>(() => lastTab(tabs))
  const tab = tabs.includes(chosen) ? chosen : tabs[0]
  const title = tabs.length > 1 ? t('picker.title') : tab === 'emoji' ? t('picker.emoji') : t('stickers.title')
  const close = () => setPanel(undefined)
  const choices = anchor && (
    <>
      {tabs.length > 1 && (
        <div className={styles.kinds} role="tablist" aria-label={title}>
          {tabs.map((each) => (
            <button
              type="button"
              role="tab"
              key={each}
              aria-selected={each === tab}
              onClick={() => {
                setChosen(each)
                try {
                  localStorage.setItem(TAB_KEY, each)
                } catch {
                  /* Storage may be disabled. */
                }
              }}
            >
              {t(each === 'emoji' ? 'picker.emoji' : 'picker.stickers')}
            </button>
          ))}
        </div>
      )}
      <div role="tabpanel" className={styles.panel}>
        {tab === 'emoji' ? (
          <EmojiGrid
            onPick={(emoji) => {
              if (!disabled) onEmoji?.(emoji)
            }}
          />
        ) : (
          <Choices
            warn={warn}
            choose={(s) => {
              close()
              if (!disabled) onPick?.(s)
            }}
          />
        )}
      </div>
    </>
  )
  useEffect(() => {
    if (!dock) return
    const reveal = () => dock.scrollIntoView?.({ block: 'nearest' })
    reveal()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reveal) : null
    observer?.observe(dock)
    const dismiss = (event: Event) => {
      if (!dock.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setPanel(undefined)
    }
    // Once the tap is over: closed as it starts, the field and Send would move
    // from under the finger, and the tap would miss them. Captured, before what
    // was tapped in the panel may be gone from it.
    document.addEventListener('click', dismiss, true)
    return () => {
      observer?.disconnect()
      document.removeEventListener('click', dismiss, true)
    }
  }, [dock])
  return (
    <>
      <button
        type="button"
        className={className ? `${styles.trigger} ${className}` : styles.trigger}
        ref={trigger}
        aria-expanded={!!anchor}
        disabled={disabled}
        aria-label={title}
        title={title}
        onClick={({ currentTarget: button }) =>
          setPanel(
            anchor
              ? undefined
              : {
                  anchor: button.getBoundingClientRect(),
                  dock: window.innerWidth < 600 ? (button.form?.querySelector('[data-sticker-dock]') ?? null) : null,
                },
          )
        }
      >
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M21 13V8a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v8a5 5 0 0 0 5 5h5q2 0 3-1l4-4q1-1 1-3Z" />
          <path d="M14 21v-4a3 3 0 0 1 3-3h4M8 9v1m7-1v1m-7 3q1.5 2 4 1" />
        </svg>
      </button>
      {anchor &&
        (dock ? (
          createPortal(
            <div
              role="dialog"
              aria-label={title}
              className={styles.dock}
              // The search keeps focus when something found is tapped: without it the
              // tabs come back (Messages.module.css) and the tap would miss.
              onMouseDown={(e) => {
                if (!(e.target instanceof HTMLInputElement)) e.preventDefault()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') close()
                if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault()
              }}
            >
              {choices}
            </div>,
            dock,
          )
        ) : (
          <Sheet title={title} anchor={anchor} close={close}>
            {choices}
          </Sheet>
        ))}
    </>
  )
}
function Choices({ warn, choose }: { warn: boolean; choose: (s: Sticker) => void }) {
  const { slug } = useParams()
  const { profile } = useMyProfile()
  const { t } = useTranslation()
  const elsewhere = slug?.includes('@') ? slug : null
  const { loaded } = useResource<Packs>('/stickers/picker' + (slug && !elsewhere ? '?group=' + encodeURIComponent(slug) : ''))
  // A group's of another server come from there: added when they do, and left out when they don't.
  const [theirs, setTheirs] = useState<Pack[]>([])
  useEffect(() => {
    if (!elsewhere) return
    let live = true
    api<Packs>('/groups/' + encodeURIComponent(elsewhere) + '/stickers').then(
      (found) => live && setTheirs(found.packs),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [elsewhere])
  const [tab, setTab] = useState<string>()
  const [search, setSearch] = useState('')
  const key = 'recent-stickers:' + profile?.username
  if (loaded.status !== 'ready') return <p className={styles.choices}>{loaded.status === 'failed' ? errorText(loaded.error) : '…'}</p>
  const packs = [...loaded.data.packs, ...theirs]
  const recent = recentStickers(packs, readRecent(key))
  const active = tab ?? (recent.length ? 'recent' : packs[0]?.id)
  const q = search.trim().toLocaleLowerCase()
  const shown = q
    ? packs.flatMap((p) => p.stickers.filter((s) => (p.name + ' ' + (s.caption ?? '')).toLocaleLowerCase().includes(q)))
    : active === 'recent'
      ? recent
      : (packs.find((p) => p.id === active)?.stickers ?? [])
  return (
    <>
      <input
        type="search"
        placeholder={t('stickers.search')}
        aria-label={t('stickers.search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {warn && <small>{t('stickers.warning')}</small>}
      <div className={styles.tabs}>
        <button
          type="button"
          aria-pressed={active === 'recent'}
          onClick={() => {
            setSearch('')
            setTab('recent')
          }}
          title={t('stickers.recent')}
          aria-label={t('stickers.recent')}
        >
          ◷
        </button>
        {packs.map((p) => (
          <button
            type="button"
            key={p.id}
            aria-pressed={p.id === active}
            title={p.name}
            onClick={() => {
              setSearch('')
              setTab(p.id)
            }}
          >
            {p.stickers[0] ? <img src={p.stickers[0].smallUrl} alt={p.name} /> : p.name}
          </button>
        ))}
      </div>
      <div className={styles.choices}>
        {shown.map((s) => (
          <button
            type="button"
            key={s.id}
            title={s.caption ?? undefined}
            onClick={() => {
              rememberSticker(key, s.id)
              choose(s)
            }}
          >
            <img src={s.smallUrl} alt={s.caption || t('stickers.one')} />
          </button>
        ))}
        {!shown.length && <small>{t('stickers.empty')}</small>}
      </div>
      <Link to="/me/stickers">{t('stickers.mine')} →</Link>
    </>
  )
}
export function SentSticker({
  item,
  sender,
  size = 160,
  mine = false,
}: {
  item: Sticker | StickerRef
  sender?: string
  size?: number
  mine?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState('')
  const src = 'url' in item ? item.url : stickerImage(item.id, sender)
  if (!src || failed === src) return <small>{t('stickers.removed')}</small>
  const img = (
    <img
      src={src}
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
      alt={item.caption || t('stickers.one')}
      width={size}
      height={size}
      className={styles.sent}
    />
  )
  return mine ? (
    img
  ) : (
    <>
      <button
        type="button"
        className={styles.picture}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
      >
        {img}
      </button>
      {open &&
        (sender ? (
          <Sheet title={t('stickers.one')} close={() => setOpen(false)}>
            {img}
            {t('stickers.remote')}
          </Sheet>
        ) : (
          <PackPopup path={'/stickers/' + item.id} selected={item.id} preview={img} close={() => setOpen(false)} />
        ))}
    </>
  )
}

export function PackPopup({
  path,
  close,
  preview,
  selected,
  changed,
}: {
  path: string
  close: () => void
  preview?: ReactNode
  selected?: string
  changed?: () => void
}) {
  const { loaded, retry } = useResource<Pack>(path)
  const { profile } = useMyProfile()
  const { t } = useTranslation()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [chosen, select] = useState(selected)
  const pack = loaded.status === 'ready' ? loaded.data : null
  async function action(url: string, method: 'DELETE' | 'PUT', permanent = false) {
    const reason = permanent ? window.prompt(t('stickers.confirm')) : ''
    if (reason === null) return
    setError('')
    setBusy(true)
    try {
      await api(url, { method, ...(permanent && { body: { reason } }) })
      changed?.()
      if (permanent) close()
      else retry()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet title={pack?.name || t('stickers.title')} close={close}>
      {loaded.status === 'failed' ? (
        errorText(loaded.error)
      ) : !pack ? (
        '…'
      ) : (
        <>
          {pack.available ? (
            <>
              <Link to={pack.visibility === 'members' ? '/g/' + pack.owner : '/u/' + pack.owner}>@{pack.owner}</Link>
              <div className={styles.grid}>
                {pack.stickers.map((s) => (
                  <button type="button" key={s.id} aria-pressed={s.id === chosen} onClick={() => select(s.id)}>
                    <img src={s.smallUrl} alt={s.caption || t('stickers.one')} />
                  </button>
                ))}
              </div>
              {chosen && <small>{pack.stickers.find((s) => s.id === chosen)?.caption}</small>}
              {pack.canEdit && <Link to={'/stickers/' + pack.id + '/edit'}>{t('stickers.edit')}</Link>}
              {!pack.mine && (
                <Button
                  disabled={busy}
                  onClick={() => void action('/sticker-packs/' + pack.id + '/collection', pack.inCollection ? 'DELETE' : 'PUT')}
                >
                  {t(pack.inCollection ? 'stickers.uncollect' : 'stickers.collect')}
                </Button>
              )}
            </>
          ) : (
            <>
              {preview}
              <p>
                {t(
                  pack.deleted
                    ? 'stickers.deleted'
                    : pack.visibility === 'members'
                      ? 'stickers.members'
                      : pack.visibility === 'friends'
                        ? 'stickers.friendsOnly'
                        : 'stickers.locked',
                )}
              </p>
              {pack.visibility === 'members' && <Link to={'/g/' + pack.owner}>@{pack.owner}</Link>}
            </>
          )}
          {profile?.admin && (
            <>
              {chosen && (
                <Button disabled={busy} variant="secondary" onClick={() => void action('/admin/stickers/' + chosen, 'DELETE', true)}>
                  {t('stickers.takeSticker')}
                </Button>
              )}
              <Button disabled={busy} variant="secondary" onClick={() => void action('/admin/sticker-packs/' + pack.id, 'DELETE', true)}>
                {t('stickers.takePack')}
              </Button>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Sheet>
  )
}
