import { type FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { ActorAvatar } from '../components/ActorAvatar'
import { Avatar } from '../components/Avatar'
import { Button } from '../components/Button'
import { Card, CardTitle } from '../components/Card'
import { FilterTabs } from '../components/FilterTabs'
import { FriendButton } from '../components/FriendButton'
import { Icon } from '../components/Icon'
import { LoadState } from '../components/LoadState'
import { PostList } from '../components/PostList'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { ApiError, errorText } from '../lib/api'
import { initialOf, useMyProfile } from '../lib/myProfile'
import { deletePost, type Post } from '../lib/posts'
import { addressOf, type PersonResult, SEARCH_TABS, type SearchTab, searchPaths } from '../lib/search'
import { usePaged } from '../lib/usePaged'
import { useResource } from '../lib/useResource'
import { actorName, actorPath, avatarColorOf, type GroupSummary, serverOf } from '../lib/views'
import page from './Page.module.css'
import styles from './SearchPage.module.css'

/** How long typing pauses before the results follow (not for addresses: those wait for Enter). */
const TYPING_PAUSE_MS = 350
/** Of each kind on the "All" tab. */
const PREVIEW = 3
const PAGE = 20

/** `?q=…&tab=…`, leaving out what is empty or the default. */
function paramsOf(text: string, tab: SearchTab) {
  const params = new URLSearchParams()
  if (text.trim()) params.set('q', text.trim())
  if (tab !== 'all') params.set('tab', tab)
  return params
}

const personId = (result: PersonResult) => result.actor.id
const groupId = (group: GroupSummary) => group.slug

/**
 * Search: people, groups and posts by part of a name or text, and anyone on
 * another server by full address. The text and the tab live in the address
 * bar (`/search?q=…&tab=people`), so the header's field and Back work.
 */
export function SearchPage() {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const q = params.get('q')?.trim() ?? ''
  const tabParam = params.get('tab') as SearchTab | null
  const tab: SearchTab = tabParam && SEARCH_TABS.includes(tabParam) ? tabParam : 'all'
  const [text, setText] = useState(q)
  const [shownQ, setShownQ] = useState(q)

  // The header's field (or Back) changed the address: show its text here.
  // Not when this field's own typing changed it: the address has it trimmed,
  // and a space typed before a pause must stay.
  if (q !== shownQ) {
    setShownQ(q)
    if (text.trim() !== q) setText(q)
  }

  const show = (next: string, nextTab: SearchTab = tab) => setParams(paramsOf(next, nextTab), { replace: true })

  // Names and words follow the typing; an address is asked of its server only on Enter.
  useEffect(() => {
    if (text.trim() === q || addressOf(text)) return
    const timer = setTimeout(() => setParams(paramsOf(text, tab), { replace: true }), TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [text, q, tab, setParams])

  function submit(event: FormEvent) {
    event.preventDefault()
    show(text)
  }

  const address = addressOf(q)
  const pendingAddress = addressOf(text) && text.trim() !== q ? text.trim() : null

  return (
    <main className={page.withAside}>
      <div className={page.stack}>
        <h1 className={styles.title}>{t('search.title')}</h1>
        <form role="search" className={styles.form} onSubmit={submit}>
          <Icon name="search" size={18} className={styles.fieldIcon} />
          <label htmlFor="search-page-field" className="visually-hidden">
            {t('search.fieldLabel')}
          </label>
          <input
            id="search-page-field"
            type="search"
            className={styles.field}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('search.placeholder')}
            autoComplete="off"
            enterKeyHint="search"
            // Arriving with nothing to show yet: ready for typing.
            autoFocus={!q}
          />
        </form>

        {pendingAddress && (
          <p className={`${page.mutedText} ${styles.pad}`}>{t('search.pressEnter', { address: pendingAddress })}</p>
        )}
        {address ? (
          // Stays while another address is typed: shown again, it mustn't ask its server again.
          <AddressResult key={q} text={q} host={address.host} />
        ) : pendingAddress ? null : !q ? (
          <Card className={styles.empty}>
            <Icon name="search" size={28} />
            <p className={styles.emptyTitle}>{t('search.empty.title')}</p>
            <p className={page.mutedText}>{t('search.empty.body')}</p>
          </Card>
        ) : (
          <>
            <div className={styles.pad}>
              <FilterTabs<SearchTab>
                label={t('search.tabsLabel')}
                value={tab}
                onChange={(value) => show(q, value)}
                options={SEARCH_TABS.map((value) => ({ value, label: t(`search.tabs.${value}`) }))}
              />
            </div>
            {tab === 'all' && <AllResults q={q} onMore={(value) => show(q, value)} />}
            {tab === 'people' && <PeopleResults q={q} />}
            {tab === 'groups' && <GroupResults q={q} />}
            {tab === 'posts' && <PostResults q={q} />}
          </>
        )}
      </div>

      <aside className={page.aside}>
        <Card>
          <CardTitle>{t('search.aside.title')}</CardTitle>
          <p className={page.mutedText}>{t('search.aside.body')}</p>
        </Card>
      </aside>
    </main>
  )
}

/** A few of each kind, with a way to see all of one. */
function AllResults({ q, onMore }: { q: string; onMore: (tab: SearchTab) => void }) {
  const { t } = useTranslation()
  const people = usePaged<PersonResult>(searchPaths.people(q), PREVIEW, personId)
  const groups = usePaged<GroupSummary>(searchPaths.groups(q), PREVIEW, groupId)
  const posts = usePaged<Post>(searchPaths.posts(q), PREVIEW, (post) => post.id)
  const all = [people, groups, posts]

  if (all.every((list) => list.status === 'ready' && !list.stale && list.items.length === 0)) return <NothingFound q={q} />
  const stale = all.some((list) => list.stale)

  const more = (kind: Exclude<SearchTab, 'all'>, list: { status: string; more: string }) =>
    list.status === 'ready' &&
    list.more !== 'done' && (
      <button type="button" className={styles.moreLink} onClick={() => onMore(kind)}>
        {t(`search.all.${kind}`)}
      </button>
    )
  const empty = (list: { status: string; items: unknown[] }) => list.status === 'ready' && list.items.length === 0

  return (
    <div className={stale ? `${styles.results} ${styles.stale}` : styles.results} aria-busy={stale} inert={stale}>
      {[
        { kind: 'people' as const, list: people, body: <PeopleList list={people} /> },
        { kind: 'groups' as const, list: groups, body: <GroupList list={groups} /> },
      ].map(
        ({ kind, list, body }) =>
          !empty(list) && (
            <Card key={kind} padded={false} className={styles.section}>
              <div className={styles.sectionHead}>
                <CardTitle>{t(`search.tabs.${kind}`)}</CardTitle>
              </div>
              {body}
              {list.more !== 'done' && list.status === 'ready' && <div className={styles.sectionFoot}>{more(kind, list)}</div>}
            </Card>
          ),
      )}
      {!empty(posts) && (
        // Posts are cards themselves: a heading over them, not a card around them.
        <section className={styles.postsSection} aria-labelledby="search-posts-title">
          <h2 id="search-posts-title" className={styles.postsTitle}>
            {t('search.tabs.posts')}
          </h2>
          {posts.status === 'ready' ? (
            <PostList
              posts={posts.items}
              onDelete={async (post) => {
                await deletePost(post)
                posts.remove((item) => item.id === post.id)
              }}
            />
          ) : (
            <Card>
              <ListState list={posts} />
            </Card>
          )}
          {more('posts', posts)}
        </section>
      )}
    </div>
  )
}

function PeopleResults({ q }: { q: string }) {
  const people = usePaged<PersonResult>(searchPaths.people(q), PAGE, personId)
  if (people.status === 'ready' && !people.stale && people.items.length === 0) return <NothingFound q={q} />
  return (
    <Card padded={false} className={people.stale ? styles.stale : undefined} aria-busy={people.stale} inert={people.stale}>
      <PeopleList list={people} paged />
    </Card>
  )
}

function GroupResults({ q }: { q: string }) {
  const groups = usePaged<GroupSummary>(searchPaths.groups(q), PAGE, groupId)
  if (groups.status === 'ready' && !groups.stale && groups.items.length === 0) return <NothingFound q={q} />
  return (
    <Card padded={false} className={groups.stale ? styles.stale : undefined} aria-busy={groups.stale} inert={groups.stale}>
      <GroupList list={groups} paged />
    </Card>
  )
}

function PostResults({ q }: { q: string }) {
  const posts = usePaged<Post>(searchPaths.posts(q), PAGE, (post) => post.id)
  if (posts.status === 'ready' && !posts.stale && posts.items.length === 0) return <NothingFound q={q} />
  if (posts.status !== 'ready')
    return (
      <Card>
        <ListState list={posts} />
      </Card>
    )
  // While the next query loads, these posts stay (dimmed), so the page doesn't jump.
  return (
    <div className={posts.stale ? styles.stale : undefined} aria-busy={posts.stale} inert={posts.stale}>
      <PostList
        posts={posts.items}
        onDelete={async (post) => {
          await deletePost(post)
          posts.remove((item) => item.id === post.id)
        }}
      />
      <MoreButton list={posts} />
    </div>
  )
}

type List<T> = ReturnType<typeof usePaged<T>>

/** Loading, or the way back when it failed; nothing once loaded. */
function ListState({ list }: { list: { status: string; error?: unknown; retry: () => void } }) {
  if (list.status === 'ready') return null
  return (
    <div className={styles.listState}>
      <LoadState
        failed={list.status === 'failed'}
        message={list.status === 'failed' ? errorText(list.error) : undefined}
        onRetry={list.retry}
      />
    </div>
  )
}

/** "Show more" under a paged list. */
function MoreButton({ list }: { list: { status: string; more: string; loadMore: () => void } }) {
  const { t } = useTranslation()
  if (list.status !== 'ready' || list.more === 'done') return null
  return (
    <div className={styles.sectionFoot}>
      <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.more === 'loading'}>
        {list.more === 'loading' ? t('app.loading') : list.more === 'failed' ? t('search.moreFailed') : t('search.more')}
      </Button>
    </div>
  )
}

function PeopleList({ list, paged = false }: { list: List<PersonResult>; paged?: boolean }) {
  if (list.status !== 'ready') return <ListState list={list} />
  return (
    <>
      <ul className={styles.list}>
        {list.items.map((result) => (
          <li key={result.actor.id} className={styles.row}>
            <PersonRow
              result={result}
              onFriendship={(friendship) =>
                list.update(
                  (item) => item.actor.id === result.actor.id,
                  (item) => ({ ...item, friendship }),
                )
              }
            />
          </li>
        ))}
      </ul>
      {paged && <MoreButton list={list} />}
    </>
  )
}

/** A person found: their page, where the user stands with them, and the next step. */
function PersonRow({ result, onFriendship }: { result: PersonResult; onFriendship: (f: PersonResult['friendship']) => void }) {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  const { actor } = result
  const name = actorName(actor)
  const server = serverOf(actor.handle)
  const nameLink = result.local ? (
    <Link to={result.self ? '/me' : actor.type === 'group' ? `/g/${actor.username}` : `/u/${actor.username}`} className={styles.name}>
      {name}
    </Link>
  ) : actor.type === 'person' && actor.handle ? (
    // A person of another server: their page here, asked of their server through this one.
    <Link to={actorPath(actor, mine.handle)} state={{ url: actor.url }} className={styles.name}>
      {name}
    </Link>
  ) : (
    <a href={actor.url} className={styles.name} target="_blank" rel="noopener noreferrer">
      {name}
    </a>
  )
  return (
    <>
      <ActorAvatar actor={actor} size={48} />
      <div className={styles.info}>
        <span className={styles.nameLine}>
          {nameLink}
          {actor.verified && <VerifiedBadge server={server} />}
          {!result.local && server && <span className={styles.chip}>{server}</span>}
        </span>
        <span className={`${page.mutedText} ${styles.handle}`}>{actor.handle}</span>
      </div>
      {/* Someone on another server: asked there by their full address, and their own server's page is a link away. */}
      <div className={result.local ? styles.actions : `${styles.actions} ${styles.remoteActions}`}>
        {result.self ? (
          <span className={styles.you}>{t('search.you')}</span>
        ) : (
          <>
            {actor.type === 'person' && actor.handle && (
              <FriendButton
                handle={actor.handle}
                name={name}
                friendship={result.friendship}
                banned={actor.banned}
                onChange={onFriendship}
              />
            )}
            {!result.local && (
              <a href={actor.url} className={styles.external} target="_blank" rel="noopener noreferrer">
                {t('search.openOn', { server })}
                <Icon name="external" size={14} />
              </a>
            )}
          </>
        )}
      </div>
    </>
  )
}

function GroupList({ list, paged = false }: { list: List<GroupSummary>; paged?: boolean }) {
  const { t } = useTranslation()
  if (list.status !== 'ready') return <ListState list={list} />
  return (
    <>
      <ul className={styles.list}>
        {list.items.map((group) => (
          <li key={group.slug} className={styles.row}>
            <Avatar
              initial={initialOf(group.name)}
              color={avatarColorOf(group.handle)}
              src={group.avatar?.smallUrl}
              size={48}
              shape="square"
            />
            <div className={styles.info}>
              <Link to={`/g/${group.slug}`} className={styles.name}>
                {group.name}
              </Link>
              <span className={`${page.mutedText} ${styles.handle}`}>
                {group.handle} · {t('group.members', { count: group.counts.members })}
              </span>
            </div>
            {group.membership?.status === 'active' && <span className={styles.you}>{t('search.member')}</span>}
          </li>
        ))}
      </ul>
      {paged && <MoreButton list={list} />}
    </>
  )
}

function NothingFound({ q }: { q: string }) {
  const { t } = useTranslation()
  return (
    <Card className={styles.empty}>
      <p className={styles.emptyTitle}>{t('search.nothing.title', { q })}</p>
      <p className={page.mutedText}>{t('search.nothing.body')}</p>
    </Card>
  )
}

/** Whoever is at a full address, here or on another server. */
function AddressResult({ text, host }: { text: string; host: string }) {
  const { t } = useTranslation()
  const { profile: mine } = useMyProfile()
  const found = useResource<PersonResult>(searchPaths.address(text))
  const { loaded } = found

  if (loaded.status === 'loading') {
    const here = host === serverOf(mine.handle)
    return (
      <Card className={styles.state} role="status" aria-busy="true">
        <span className={styles.spinner} aria-hidden="true" />
        <p className={page.mutedText}>{here ? t('app.loading') : t('search.address.looking', { server: host })}</p>
      </Card>
    )
  }
  if (loaded.status === 'failed') {
    const code = loaded.error instanceof ApiError ? loaded.error.code : null
    const message =
      code === 'ACTOR_NOT_FOUND'
        ? t('search.address.notFound', { server: host, name: `@${text.replace(/^@/, '').split('@')[0]}` })
        : code === 'SERVER_UNREACHABLE'
          ? t('search.address.unreachable', { server: host })
          : errorText(loaded.error)
    return (
      <Card className={styles.state} role="alert">
        <p>{message}</p>
        {code !== 'ACTOR_NOT_FOUND' && code !== 'VALIDATION_FAILED' && (
          <Button variant="secondary" size="sm" onClick={found.retry}>
            {t('app.retry')}
          </Button>
        )}
      </Card>
    )
  }

  const result = loaded.data
  return (
    <Card padded={false} className={styles.section}>
      <div className={styles.sectionHead}>
        <CardTitle>{t('search.address.title')}</CardTitle>
      </div>
      <div className={styles.row}>
        <PersonRow
          result={result}
          onFriendship={(friendship) => found.update((data) => ({ ...data, friendship }))}
        />
      </div>
      <p className={`${page.mutedText} ${styles.note}`}>
        {result.self
          ? t('search.address.self')
          : result.local
            ? t('search.address.here')
            : t('search.address.elsewhere', { server: serverOf(result.actor.handle) })}
      </p>
    </Card>
  )
}
