import { type EmojiEntry, readRecentEmoji, readTone, rememberEmoji, saveTone, searchEmoji, toned } from '@pletyvo/core/emoji'
import { MyProfileContext } from '@pletyvo/core/myProfile'
import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { loadEmoji } from '../lib/emojiLists'
import styles from './EmojiGrid.module.css'

/** Recent emoji are each account's: a browser may be shared, and some were picked for messages. */
const recentKey = (username: string | undefined) => 'recent-emoji:' + username
/** Emojibase's groups, each with the emoji its tab shows (2, skin tone parts, is left out). */
const GROUPS = [
  [0, '😀'],
  [1, '👋'],
  [3, '🐻'],
  [4, '🍔'],
  [5, '✈️'],
  [6, '⚽'],
  [7, '💡'],
  [8, '🔣'],
  [9, '🏳️'],
] as const
const HAND = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿']

type Lists = { list: EmojiEntry[]; english?: EmojiEntry[] }

/**
 * Every emoji, by group, with the recent ones first, a search over their
 * names (in Ukrainian, English names find them too) and a skin tone kept
 * on this device. Picking one calls `onPick` with it, in that tone.
 */
export function EmojiGrid({ onPick, autoFocusSearch = false }: { onPick: (emoji: string) => void; autoFocusSearch?: boolean }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language.startsWith('uk') ? 'uk' : 'en'
  const [lists, setLists] = useState<Lists | 'failed'>()
  const [attempt, setAttempt] = useState(0)
  const recentAt = recentKey(useContext(MyProfileContext)?.profile.username)
  const [recent, setRecent] = useState(() => readRecentEmoji(recentAt))
  const [tab, setTab] = useState<number | 'recent'>(() => (recent.length ? 'recent' : 0))
  const [query, setQuery] = useState('')
  const [tone, setTone] = useState(readTone)
  const [choosingTone, setChoosingTone] = useState(false)
  const grid = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    Promise.all([loadEmoji(language), language === 'en' ? undefined : loadEmoji('en')]).then(
      ([list, english]) => live && setLists({ list, english }),
      () => live && setLists('failed'),
    )
    return () => {
      live = false
    }
  }, [language, attempt])

  if (lists === 'failed')
    return (
      <p className={styles.state}>
        {t('picker.emojiFailed')}{' '}
        <button
          type="button"
          className={styles.retry}
          onClick={() => {
            setLists(undefined)
            setAttempt((n) => n + 1)
          }}
        >
          {t('app.retry')}
        </button>
      </p>
    )

  const pick = (emoji: string) => {
    rememberEmoji(recentAt, emoji)
    setRecent(readRecentEmoji(recentAt))
    onPick(emoji)
  }
  const named = new Map(lists?.list.map((entry) => [entry.emoji, entry.name]))
  const shown: { emoji: string; name: string }[] = !lists
    ? []
    : query.trim()
      ? searchEmoji(lists.list, query, lists.english).map((entry) => ({ emoji: toned(entry, tone), name: entry.name }))
      : tab === 'recent'
        ? recent.map((emoji) => ({ emoji, name: named.get(emoji) ?? emoji }))
        : lists.list.filter((entry) => entry.group === tab).map((entry) => ({ emoji: toned(entry, tone), name: entry.name }))
  const select = (next: number | 'recent') => {
    setQuery('')
    setTab(next)
    grid.current?.scrollTo?.({ top: 0 })
  }

  return (
    <div className={styles.picker}>
      <div className={styles.top}>
        <input
          type="search"
          placeholder={t('picker.searchEmoji')}
          aria-label={t('picker.searchEmoji')}
          value={query}
          autoFocus={autoFocusSearch}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className={styles.tone}
          aria-label={t('picker.tone')}
          title={t('picker.tone')}
          aria-expanded={choosingTone}
          onClick={() => setChoosingTone((open) => !open)}
        >
          {HAND[tone]}
        </button>
      </div>
      {choosingTone && (
        <div className={styles.tones} role="radiogroup" aria-label={t('picker.tone')}>
          {HAND.map((hand, n) => (
            <button
              type="button"
              key={hand}
              role="radio"
              aria-checked={n === tone}
              aria-label={n ? (t('picker.tones', { returnObjects: true }) as string[])[n - 1] : t('picker.toneNone')}
              onClick={() => {
                saveTone(n)
                setTone(n)
                setChoosingTone(false)
              }}
            >
              {hand}
            </button>
          ))}
        </div>
      )}
      <div className={styles.tabs} role="tablist" aria-label={t('picker.emoji')}>
        <button type="button" role="tab" aria-selected={!query && tab === 'recent'} aria-label={t('picker.recent')} title={t('picker.recent')} onClick={() => select('recent')}>
          ◷
        </button>
        {GROUPS.map(([group, icon]) => (
          <button
            type="button"
            role="tab"
            key={group}
            aria-selected={!query && tab === group}
            aria-label={t(`picker.groups.${group}`)}
            title={t(`picker.groups.${group}`)}
            onClick={() => select(group)}
          >
            {icon}
          </button>
        ))}
      </div>
      <div className={styles.grid} ref={grid} role="tabpanel">
        {!lists && <p className={styles.state}>…</p>}
        {shown.map(({ emoji, name }) => (
          <button type="button" key={emoji} data-emoji={emoji} title={name} aria-label={name} onClick={() => pick(emoji)}>
            {emoji}
          </button>
        ))}
        {lists && !shown.length && <p className={styles.state}>{query.trim() ? t('picker.noEmoji') : t('picker.noRecent')}</p>}
      </div>
    </div>
  )
}
