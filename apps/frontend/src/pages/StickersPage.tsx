import { api, ApiError, errorText } from '@pletyvo/api-client/api'
import { move } from '@pletyvo/core/stickers'
import { useResource } from '@pletyvo/core/useResource'
import type { GroupView, Pack, Packs } from '@pletyvo/types'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { PackPopup, Sheet } from '../components/Stickers'
import styles from '../components/Stickers.module.css'
import page from './Page.module.css'

function GroupPacks({ slug }: { slug: string }) {
  const { loaded } = useResource<GroupView>('/groups/' + encodeURIComponent(slug))
  const membership = loaded.status === 'ready' ? loaded.data.membership : null
  return <PackList group={slug} manage={membership?.status === 'active' && membership.role !== 'member'} />
}

export function StickersPage() {
  const { username, slug } = useParams()
  return (
    <main className={page.stack}>{slug ? <GroupPacks key={slug} slug={slug} /> : <PackList key={username ?? 'mine'} username={username} />}</main>
  )
}
function Sortable({
  index,
  count,
  change,
  children,
}: {
  index: number
  count: number
  change: (from: number, to: number) => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div
      className={styles.sort}
      draggable
      onDragStart={(e) => e.dataTransfer.setData('application/x-pletyvo-index', String(index))}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const from = e.dataTransfer.getData('application/x-pletyvo-index')
        if (from) change(Number(from), index)
      }}
    >
      {children}
      {count > 1 && (
        <div className={styles.arrows}>
          <button type="button" disabled={!index} aria-label={t('stickers.earlier')} onClick={() => change(index, index - 1)}>
            ←
          </button>
          <button type="button" disabled={index === count - 1} aria-label={t('stickers.later')} onClick={() => change(index, index + 1)}>
            →
          </button>
        </div>
      )}
    </div>
  )
}

export function PackList({
  username,
  group,
  aside = false,
  manage = false,
}: {
  username?: string
  group?: string
  aside?: boolean
  manage?: boolean
}) {
  const mine = !username && !group
  const path = group
    ? '/groups/' + encodeURIComponent(group) + '/sticker-packs'
    : username
      ? '/profiles/' + encodeURIComponent(username) + '/sticker-packs'
      : '/sticker-packs/mine'
  const { loaded, retry, update } = useResource<Packs>(path)
  const { t } = useTranslation()
  const [popup, open] = useState('')
  const [creating, create] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (loaded.status !== 'ready') return <Card>{loaded.status === 'failed' ? errorText(loaded.error) : '…'}</Card>
  const { packs, limit } = loaded.data
  const own = mine ? packs.filter((p) => p.mine) : packs
  const collection = packs.filter((p) => p.inCollection)
  async function order(from: number, to: number) {
    if (busy) return
    const sorted = move(collection, from, to)
    setBusy(true)
    try {
      await api('/sticker-packs/collection/order', { method: 'PUT', body: { packIds: sorted.map((p) => p.id) } })
      update((data) => ({ ...data, packs: [...own, ...sorted] }))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const card = (p: Pack) => (
    <div key={p.id} className={styles.row}>
      <button type="button" disabled={!p.available} onClick={() => open(p.id)}>
        <span className={styles.strip}>
          {p.stickers.slice(0, 3).map((s) => (
            <img key={s.id} src={s.smallUrl} alt={s.caption ?? ''} />
          ))}
        </span>
        <strong>{p.available ? p.name : t('stickers.locked')}</strong>
        {p.available && (
          <small>
            {p.visibility === 'members' ? t('stickers.membersLabel') : t(`stickers.${p.visibility}` as const)} · {p.stickers.length}
          </small>
        )}
      </button>
      {p.canEdit && <Link to={'/stickers/' + p.id + '/edit'}>{t('stickers.edit')}</Link>}
    </div>
  )
  return (
    <>
      <Card>
        <div className={styles.heading}>
          <h2>
            {t(group ? 'stickers.group' : mine ? 'stickers.mine' : 'stickers.title')} · {own.length}
          </h2>
          {mine && <Link to="/me/stickers/new">{t('stickers.new')}</Link>}
        </div>
        {group && <small>{t('stickers.members')}</small>}
        {!own.length && <p>{t('stickers.empty')}</p>}
        {(aside ? own.slice(0, 2) : own).map(card)}
        <div className={styles.actions}>
          {group && manage && (
            <Button size="sm" variant="secondary" onClick={() => create(true)}>
              ＋ {t('stickers.new')}
            </Button>
          )}
          {aside && own.length > 2 && <Link to={'/g/' + group + '/stickers'}>{t('stickers.all')}</Link>}
        </div>
      </Card>
      {mine && (
        <Card>
          <h2>{t('stickers.collection')}</h2>
          {!collection.length && <p>{t('stickers.hint')}</p>}
          {collection.map((p, index) => (
            <Sortable key={p.id} index={index} count={collection.length} change={(a, b) => void order(a, b)}>
              {card(p)}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void api('/sticker-packs/' + p.id + '/collection', { method: 'DELETE' }).then(retry, (err) => setError(errorText(err)))
                }
              >
                {t('stickers.uncollect')}
              </Button>
            </Sortable>
          ))}
          {error && <p role="alert">{error}</p>}
        </Card>
      )}
      {popup && <PackPopup path={'/sticker-packs/' + popup} close={() => open('')} changed={retry} />}
      {creating && (
        <Sheet title={t('stickers.new')} close={() => create(false)}>
          <PackForm
            limit={limit}
            group={group}
            done={() => {
              create(false)
              retry()
            }}
          />
        </Sheet>
      )}
    </>
  )
}
export function StickerEditor() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { t } = useTranslation()
  const mine = useResource<Packs>('/sticker-packs/mine')
  if (mine.loaded.status !== 'ready') return <Card>{mine.loaded.status === 'failed' ? errorText(mine.loaded.error) : '…'}</Card>
  const limit = mine.loaded.data.limit
  if (id) return <Existing key={id} id={id} limit={limit} />
  return (
    <main className={page.stack}>
      <Card>
        <h1>{t('stickers.new')}</h1>
        <PackForm limit={limit} done={() => void navigate('/me/stickers')} />
      </Card>
    </main>
  )
}
function Existing({ id, limit }: { id: string; limit: number }) {
  const { loaded } = useResource<Pack>('/sticker-packs/' + id)
  const { t } = useTranslation()
  const navigate = useNavigate()
  if (loaded.status !== 'ready') return <Card>{loaded.status === 'failed' ? errorText(loaded.error) : '…'}</Card>
  const pack = loaded.data
  if (!pack.canEdit) return <Card>{t('stickers.locked')}</Card>
  const group = pack.visibility === 'members' ? pack.owner : undefined
  const done = () => void navigate(group ? '/g/' + group : '/me/stickers')
  const form = <PackForm group={group} pack={pack} limit={limit} done={done} />
  return group ? (
    <Sheet title={t('stickers.edit')} close={done}>
      {form}
    </Sheet>
  ) : (
    <main className={page.stack}>
      <Card>
        <h1>{t('stickers.edit')}</h1>
        {form}
      </Card>
    </main>
  )
}
type Draft = { id?: string; mediaId?: string; caption: string; src: string }
function PackForm({ group, pack, limit, done }: { group?: string; pack?: Pack; limit: number; done: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState(pack?.name ?? '')
  const [visibility, setVisibility] = useState<string>(pack?.visibility ?? 'public')
  const [progress, setProgress] = useState('')
  const [items, setItems] = useState<Draft[]>(() => pack?.stickers.map((s) => ({ id: s.id, caption: s.caption ?? '', src: s.smallUrl })) ?? [])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function add(files: File[]) {
    const fit = limit ? files.slice(0, Math.max(0, limit - items.length)) : files
    setBusy(true)
    setError('')
    const added: Draft[] = []
    const errors = new Set<string>()
    for (const [position, file] of fit.entries()) {
      if (!mounted.current) return
      setProgress(position + 1 + ' / ' + fit.length)
      try {
        if (file.size > 524288) {
          errors.add(t('stickers.files'))
          continue
        }
        const form = new FormData()
        form.append('kind', 'sticker')
        form.append('file', file)
        const upload = () => api<{ id: string; smallUrl: string }>('/media', { method: 'POST', form })
        // Media uploads share a per-minute limit with profile and post photos.
        const result = await upload().catch(async (err: unknown) => {
          if (!(err instanceof ApiError) || err.status !== 429) throw err
          setProgress(t('stickers.wait'))
          await new Promise((resolve) => setTimeout(resolve, 61000))
          if (!mounted.current) throw err
          return upload()
        })
        added.push({ mediaId: result.id, caption: '', src: result.smallUrl })
      } catch (err) {
        errors.add(errorText(err))
      }
    }
    if (files.length > fit.length) errors.add(t('stickers.skipped', { number: files.length - fit.length }))
    setProgress('')
    setItems((old) => [...old, ...added])
    setBusy(false)
    setError([...errors].join(' '))
  }
  async function save(remove = false) {
    if (busy || (remove && !window.confirm(t('stickers.deleteConfirm')))) return
    setBusy(true)
    setError('')
    const path = pack ? '/sticker-packs/' + pack.id : group ? '/groups/' + group + '/sticker-packs' : '/sticker-packs'
    try {
      await api(
        path,
        remove
          ? { method: 'DELETE' }
          : {
              method: pack ? 'PATCH' : 'POST',
              body: { name, ...(!group && { visibility }), stickers: items.map(({ id, mediaId, caption }) => ({ id, mediaId, caption })) },
            },
      )
      if (mounted.current) done()
    } catch (err) {
      if (!mounted.current) return
      setError(errorText(err))
      setBusy(false)
    }
  }
  return (
    <form
      className={styles.form}
      data-unsent={
        busy ||
        name !== (pack?.name ?? '') ||
        visibility !== (pack?.visibility ?? 'public') ||
        items.length !== (pack?.stickers.length ?? 0) ||
        items.some((item, i) => item.id !== pack?.stickers[i]?.id || item.caption !== (pack?.stickers[i]?.caption ?? '')) ||
        undefined
      }
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label>
        {t('stickers.name')}
        <input required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {group ? (
        <small>{t('stickers.members')}</small>
      ) : (
        <label>
          {t('stickers.visibility')}
          <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            {(['public', 'friends', 'private'] as const).map((v) => (
              <option key={v} value={v}>
                {t(`stickers.${v}` as const)}
              </option>
            ))}
          </select>
        </label>
      )}
      <strong>
        {t('stickers.title')} · {items.length}
        {limit ? ' / ' + limit : ''}
      </strong>
      <small>
        {t('stickers.files')} {t('stickers.cover')}
      </small>
      <div className={styles.editor}>
        {items.map((item, i) => (
          <Sortable key={item.id ?? item.mediaId} count={items.length} index={i} change={(a, b) => setItems(move(items, a, b))}>
            <img src={item.src} alt={item.caption || t('stickers.one')} />
            <button
              type="button"
              className={styles.remove}
              aria-label={t('stickers.remove')}
              onClick={() => setItems(items.filter((s) => s !== item))}
            >
              ×
            </button>
            <input
              maxLength={100}
              placeholder={t('stickers.caption')}
              aria-label={t('stickers.caption')}
              value={item.caption}
              onChange={(e) => setItems(items.map((s) => (s === item ? { ...s, caption: e.target.value } : s)))}
            />
          </Sortable>
        ))}
        {limit > 0 && items.length >= limit ? (
          <small>{t('stickers.full')}</small>
        ) : (
          <label className={styles.add}>
            ＋ {t('stickers.add')}
            <input
              type="file"
              multiple
              className="visually-hidden"
              disabled={busy}
              accept="image/png,image/webp,image/gif"
              onChange={(e) => {
                void add(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button type="submit" disabled={busy || !items.length || !name.trim()}>
          {busy ? progress || '…' : t('stickers.save')}
        </Button>
        {pack && (
          <Button variant="secondary" disabled={busy} onClick={() => void save(true)}>
            {t('stickers.delete')}
          </Button>
        )}
      </div>
    </form>
  )
}
