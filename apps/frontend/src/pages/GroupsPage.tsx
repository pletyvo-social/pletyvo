import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { Button } from '../components/Button'
import { buttonClassName } from '../components/buttonClassName'
import { Card, CardTitle } from '../components/Card'
import { FilterTabs } from '../components/FilterTabs'
import { GroupCard } from '../components/GroupCard'
import { LoadState } from '../components/LoadState'
import { TextField } from '../components/TextField'
import { api, errorText } from '../lib/api'
import { topicHref, type GroupTopic } from '../lib/groups'
import { useMyProfile } from '../lib/myProfile'
import { addressOf } from '../lib/search'
import { useResource } from '../lib/useResource'
import { groupPath, type GroupSummary, type Page, serverOf } from '../lib/views'
import page from './Page.module.css'
import styles from './GroupsPage.module.css'

type Tab = 'mine' | 'find'

/** How long typing pauses before the search runs. */
const SEARCH_DELAY_MS = 300
/** Groups per page of results. */
const PAGE_SIZE = 24
/** Topics offered as chips. */
const TOPICS_SHOWN = 12

/** The user's groups, invitations and requests, and finding new groups. */
export function GroupsPage() {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'find' || params.has('q') || params.has('topic') ? 'find' : 'mine'
  const topics = useResource<{ items: GroupTopic[] }>(`/group-topics?limit=${TOPICS_SHOWN}`)
  const popular = topics.loaded.status === 'ready' ? topics.loaded.data.items : []

  return (
    <div className={page.withAside}>
      <main className={page.stack}>
        <div className={styles.heading}>
          <h1 className={styles.title}>{t('groupList.title')}</h1>
          <Link to="/g/new" className={buttonClassName('primary')}>
            {t('group.create')}
          </Link>
        </div>
        <div className={styles.tabs}>
          <FilterTabs
            label={t('groupList.tabsLabel')}
            value={tab}
            options={[
              { value: 'mine', label: t('groupList.tabs.mine') },
              { value: 'find', label: t('groupList.tabs.find') },
            ]}
            onChange={(next) => setParams(next === 'find' ? { tab: 'find' } : {})}
          />
        </div>
        {tab === 'mine' ? <MyGroups onFind={() => setParams({ tab: 'find' })} /> : <FindGroups popular={popular} />}
      </main>
      <aside className={`${page.aside} ${styles.aside}`}>
        {tab === 'find' ? (
          <Card>
            <CardTitle>{t('groupList.notFoundTitle')}</CardTitle>
            <p className={page.mutedText}>{t('groupList.notFoundBody')}</p>
            <Link to="/g/new" className={buttonClassName('secondary', 'sm')}>
              {t('group.create')}
            </Link>
          </Card>
        ) : (
          popular.length > 0 && (
            <Card>
              <CardTitle>{t('groupList.popularTitle')}</CardTitle>
              <ul className={styles.asideTopics}>
                {popular.map(({ topic, groups }) => (
                  <li key={topic}>
                    <Link to={topicHref(topic)}>#{topic}</Link>
                    <span className={page.mutedText}>{groups}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )
        )}
      </aside>
    </div>
  )
}

/** Invitations and requests first, then the groups the user is in. Each list pages and fails on its own. */
function MyGroups({ onFind }: { onFind: () => void }) {
  const { t } = useTranslation()
  const active = usePagedGroups('/groups/mine?status=active&limit=50')
  const invited = usePagedGroups('/groups/mine?status=invited&limit=50')
  const pending = usePagedGroups('/groups/mine?status=pending&limit=50')
  const invitations = invited.status === 'ready' ? invited.items : []
  const requests = pending.status === 'ready' ? pending.items : []
  const failures = [invited, pending].flatMap((other) =>
    other.status === 'failed' ? [{ message: errorText(other.error), retry: other.retry }] : [],
  )

  // A card's change moves it between the lists: read them all again.
  const reload = () => {
    active.retry()
    invited.retry()
    pending.retry()
  }

  return (
    <>
      {failures.map(({ message, retry }, index) => (
        <LoadState key={index} failed message={message} onRetry={retry} />
      ))}
      {invited.status === 'ready' && invitations.length > 0 && (
        <GroupSection title={t('groupList.invitationsTitle')} list={invited} onChange={reload} />
      )}
      {pending.status === 'ready' && requests.length > 0 && (
        <GroupSection title={t('groupList.requestsTitle')} list={pending} onChange={reload} />
      )}
      {active.status !== 'ready' ? (
        <LoadState
          failed={active.status === 'failed'}
          message={active.status === 'failed' ? errorText(active.error) : undefined}
          onRetry={active.retry}
        />
      ) : active.items.length > 0 ? (
        <GroupSection
          title={invitations.length + requests.length > 0 ? t('groupList.mineTitle') : undefined}
          list={active}
          onChange={reload}
        />
      ) : (
        <Card className={styles.empty}>
          <p className={styles.emptyTitle}>{t('group.listEmpty')}</p>
          <p className={page.mutedText}>{t('groupList.emptyHint')}</p>
          <div className={styles.emptyActions}>
            <Button variant="secondary" onClick={onFind}>
              {t('groupList.tabs.find')}
            </Button>
            <Link to="/g/new" className={buttonClassName('primary')}>
              {t('group.create')}
            </Link>
          </div>
        </Card>
      )}
    </>
  )
}

type ReadyPaged = Extract<Paged, { status: 'ready' }>

/** "Show more" for a paged list, and the error of the last try. */
function MoreGroups({ list }: { list: ReadyPaged }) {
  const { t } = useTranslation()
  return (
    <>
      {list.moreError && (
        <p role="alert" className={styles.error}>
          {list.moreError}
        </p>
      )}
      {list.hasMore && (
        <Button variant="secondary" className={styles.more} disabled={list.loadingMore} onClick={list.loadMore}>
          {t('groupList.more')}
        </Button>
      )}
    </>
  )
}

function GroupSection({ title, list, onChange }: { title?: string; list: ReadyPaged; onChange?: () => void }) {
  return (
    <section className={styles.section}>
      {title && (
        <h2 className={styles.sectionTitle}>
          {title} <span className={styles.count}>{list.items.length}{list.hasMore && '+'}</span>
        </h2>
      )}
      <div className={styles.grid}>
        {list.items.map((group) => (
          <GroupCard key={group.slug} group={group} onChange={onChange} />
        ))}
      </div>
      <MoreGroups list={list} />
    </section>
  )
}

/**
 * What to search for: the slug of an address on this server (`@kino@host`),
 * since the backend matches names and bare slugs. A foreign address, or any
 * other text, is searched as typed.
 */
function searchTerm(query: string, host: string | undefined): string {
  const address = addressOf(query)
  return address && address.host === host?.toLowerCase() ? address.name.toLowerCase() : query
}

/** Search by name or address, or by topic; both live in the address, so a result can be shared. */
function FindGroups({ popular }: { popular: GroupTopic[] }) {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const topic = params.get('topic') ?? ''
  const [typed, setTyped] = useState(query)

  // The address follows the typing after a pause, and the typing follows the address (back, a topic link).
  const [lastQuery, setLastQuery] = useState(query)
  if (query !== lastQuery) {
    setLastQuery(query)
    // Only an outside change: a pause in typing leaves the spaces being typed alone.
    if (query !== typed.trim()) setTyped(query)
  }
  useEffect(() => {
    const next = typed.trim()
    if (next === query) return
    const timer = setTimeout(() => {
      setParams(
        (current) => {
          const changed = new URLSearchParams(current)
          changed.set('tab', 'find')
          if (next) changed.set('q', next)
          else changed.delete('q')
          return changed
        },
        { replace: true },
      )
    }, SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [typed, query, setParams])

  const pickTopic = (next: string) =>
    setParams((current) => {
      const changed = new URLSearchParams(current)
      changed.set('tab', 'find')
      if (next) changed.set('topic', next)
      else changed.delete('topic')
      return changed
    })

  // This server is the one in the user's own address.
  const { profile } = useMyProfile()
  const search = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (query) search.set('query', searchTerm(query, serverOf(profile.handle)))
  if (topic) search.set('topic', topic)
  const results = usePagedGroups(`/groups?${search}`)
  // The address of a group of another Pletyvo server: opened there, through this one.
  const address = addressOf(query)
  const elsewhere = address && address.host !== serverOf(profile.handle)?.toLowerCase() ? `@${address.name}@${address.host}` : null
  const chips = topic && !popular.some((p) => p.topic === topic) ? [{ topic, groups: 0 }, ...popular] : popular

  return (
    <>
      <Card>
        <TextField
          type="search"
          label={t('groupList.searchLabel')}
          placeholder={t('groupList.searchPlaceholder')}
          value={typed}
          maxLength={100}
          onChange={(event) => setTyped(event.target.value)}
        />
        {chips.length > 0 && (
          <div role="group" aria-label={t('groupList.topicsLabel')} className={styles.chips}>
            {chips.map(({ topic: name }) => (
              <button
                key={name}
                type="button"
                className={styles.chip}
                aria-pressed={name === topic}
                onClick={() => pickTopic(name === topic ? '' : name)}
              >
                #{name}
              </button>
            ))}
          </div>
        )}
      </Card>
      {elsewhere && (
        <Card>
          <Link to={groupPath(elsewhere)} className={buttonClassName('secondary')}>
            {t('groupList.openElsewhere', { address: elsewhere })}
          </Link>
          <p className={page.mutedText}>{t('groupList.openElsewhereHint')}</p>
        </Card>
      )}
      <h2 className={styles.sectionTitle} aria-live="polite">
        {query && topic
          ? t('groupList.resultsBoth', { query, topic })
          : query
            ? t('groupList.resultsQuery', { query })
            : topic
              ? t('groupList.resultsTopic', { topic })
              : t('groupList.resultsAll')}
      </h2>
      {results.status !== 'ready' ? (
        <LoadState
          failed={results.status === 'failed'}
          message={results.status === 'failed' ? errorText(results.error) : undefined}
          onRetry={results.retry}
        />
      ) : results.items.length === 0 ? (
        <Card className={styles.empty}>
          <p className={styles.emptyTitle}>{t('groupList.nothingFound')}</p>
          <p className={page.mutedText}>{t('groupList.nothingFoundHint')}</p>
          <Link to="/g/new" className={buttonClassName('primary')}>
            {t('group.create')}
          </Link>
        </Card>
      ) : (
        <>
          <div className={styles.grid}>
            {results.items.map((group) => (
              <GroupCard key={group.slug} group={group} />
            ))}
          </div>
          <MoreGroups list={results} />
        </>
      )}
    </>
  )
}

type Paged =
  | { status: 'loading' | 'failed'; error?: unknown; retry: () => void }
  | {
      status: 'ready'
      items: GroupSummary[]
      hasMore: boolean
      loadingMore: boolean
      moreError: string
      loadMore: () => void
      retry: () => void
    }

/**
 * The first page of `path`, and the pages after it on "Show more". What was
 * added belongs to the first page it was added to: a fresh first page (another
 * filter, or the same one again) starts over, and a late answer for an older
 * one is dropped.
 */
function usePagedGroups(path: string): Paged {
  const first = useResource<Page<GroupSummary>>(path)
  const [more, setMore] = useState<{
    base: Page<GroupSummary> | null
    items: GroupSummary[]
    cursor: string | null
    loading: boolean
    error: string
  }>({ base: null, items: [], cursor: null, loading: false, error: '' })
  const { loaded } = first
  if (loaded.status !== 'ready') {
    return { status: loaded.status, error: loaded.status === 'failed' ? loaded.error : undefined, retry: first.retry }
  }
  const base = loaded.data
  const own = more.base === base
  const items = own ? [...base.items, ...more.items] : base.items
  const cursor = own ? more.cursor : base.nextCursor
  const loadingMore = own && more.loading

  async function loadMore() {
    if (!cursor || loadingMore) return
    const before = own ? more.items : []
    setMore({ base, items: before, cursor, loading: true, error: '' })
    try {
      const next = await api<Page<GroupSummary>>(`${path}&cursor=${encodeURIComponent(cursor)}`)
      setMore((current) =>
        current.base === base
          ? { base, items: [...before, ...next.items], cursor: next.nextCursor, loading: false, error: '' }
          : current,
      )
    } catch (failure) {
      setMore((current) =>
        current.base === base ? { base, items: before, cursor, loading: false, error: errorText(failure) } : current,
      )
    }
  }

  return {
    status: 'ready',
    items,
    hasMore: cursor !== null,
    loadingMore,
    moreError: own ? more.error : '',
    loadMore: () => void loadMore(),
    retry: first.retry,
  }
}
