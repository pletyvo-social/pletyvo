import { errorText } from '@pletyvo/api-client/api'
import { audienceOf, PACK_VISIBILITIES, STICKER_LIMITS } from '@pletyvo/core/stickers'
import { usePackForm } from '@pletyvo/core/usePackForm'
import { usePacks } from '@pletyvo/core/usePacks'
import { useResource } from '@pletyvo/core/useResource'
import type { GroupView, Pack, Packs } from '@pletyvo/types'
import { useState, type ReactNode } from 'react'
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
  const { loaded, retry, refresh, limit, own, collection, order, uncollect, leaving, error } = usePacks({ username, group })
  const { t } = useTranslation()
  const [popup, open] = useState('')
  const [creating, create] = useState(false)
  if (loaded.status !== 'ready') return <Card>{loaded.status === 'failed' ? errorText(loaded.error) : '…'}</Card>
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
            {t(`stickers.${audienceOf(p)}`)} · {p.stickers.length}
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
              <Button size="sm" variant="secondary" disabled={leaving !== null} onClick={() => void uncollect(p)}>
                {t('stickers.uncollect')}
              </Button>
            </Sortable>
          ))}
          {error && <p role="alert">{error}</p>}
        </Card>
      )}
      {popup && <PackPopup path={'/sticker-packs/' + popup} close={() => open('')} changed={() => void refresh()} />}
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
function PackForm({ group, pack, limit, done }: { group?: string; pack?: Pack; limit: number; done: () => void }) {
  const { t } = useTranslation()
  const form = usePackForm({ group, pack, limit })
  const { items, busy, error } = form
  async function finish(work: () => Promise<boolean>) {
    if (await work()) done()
  }
  return (
    <form
      className={styles.form}
      data-unsent={busy || form.changed || undefined}
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy) void finish(form.save)
      }}
    >
      <label>
        {t('stickers.name')}
        <input required maxLength={STICKER_LIMITS.name} value={form.name} onChange={(e) => form.setName(e.target.value)} />
      </label>
      {group ? (
        <small>{t('stickers.members')}</small>
      ) : (
        <label>
          {t('stickers.visibility')}
          <select value={form.visibility} onChange={(e) => form.setVisibility(e.target.value as Pack['visibility'])}>
            {PACK_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {t(`stickers.${v}`)}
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
          <Sortable key={item.id ?? item.mediaId} count={items.length} index={i} change={form.move}>
            <img src={item.src} alt={item.caption || t('stickers.one')} />
            <button
              type="button"
              className={styles.remove}
              aria-label={t('stickers.remove')}
              onClick={() => form.remove(item)}
            >
              ×
            </button>
            <input
              maxLength={STICKER_LIMITS.caption}
              placeholder={t('stickers.caption')}
              aria-label={t('stickers.caption')}
              value={item.caption}
              onChange={(e) => form.caption(item, e.target.value)}
            />
          </Sortable>
        ))}
        {form.full ? (
          <small>{t('stickers.full')}</small>
        ) : (
          <label className={styles.add}>
            ＋ {t('stickers.add')}
            <input
              type="file"
              multiple
              className="visually-hidden"
              disabled={busy}
              accept={STICKER_LIMITS.types.join()}
              onChange={(e) => {
                void form.add(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button type="submit" disabled={!form.canSave}>
          {busy ? form.progress || '…' : t('stickers.save')}
        </Button>
        {pack && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (window.confirm(t('stickers.deleteConfirm'))) void finish(form.deletePack)
            }}
          >
            {t('stickers.delete')}
          </Button>
        )}
      </div>
    </form>
  )
}
