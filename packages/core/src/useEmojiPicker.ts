import { useMemo, useState } from 'react'
import { type EmojiEntry, readRecentEmoji, readTone, rememberEmoji, saveTone, searchEmoji, toned } from './emoji'

/** The lists to pick from: in the reader's language and, beside another one, in English, whose names find emoji too. */
export type EmojiLists = { list: EmojiEntry[]; english?: EmojiEntry[] }

export type EmojiPicker = ReturnType<typeof useEmojiPicker>

/** Recent emoji are each account's: a device may be shared, and some were picked for messages. */
const recentKey = (username: string | undefined) => 'recent-emoji:' + username

type Ways = {
  /** The recent ones keep their places for as long as their tab is open, so that a finger that taps one again finds it there. */
  still?: boolean
  /** It opens on the recent ones once there are so many of them. */
  enough?: number
}

/**
 * What a picker of emoji shows: the recent ones, a group, or what is looked
 * for, in the skin tone kept on this device.
 */
export function useEmojiPicker(lists: EmojiLists | undefined, username: string | undefined, { still = false, enough = 1 }: Ways = {}) {
  const recentAt = recentKey(username)
  const [recent, setRecent] = useState(() => readRecentEmoji(recentAt))
  /** The group whose tab is open. */
  const [tab, setTab] = useState<number | 'recent'>(() => (recent.length >= enough ? 'recent' : 0))
  const [query, setQuery] = useState('')
  const [tone, setTone] = useState(readTone)

  const shown = useMemo<{ emoji: string; name: string }[]>(() => {
    if (!lists) return []
    const inTone = (entry: EmojiEntry) => ({ emoji: toned(entry, tone), name: entry.name })
    if (query.trim()) return searchEmoji(lists.list, query, lists.english).map(inTone)
    if (tab !== 'recent') return lists.list.filter((entry) => entry.group === tab).map(inTone)
    const named = new Map(lists.list.map((entry) => [entry.emoji, entry.name]))
    return recent.map((emoji) => ({ emoji, name: named.get(emoji) ?? emoji }))
  }, [lists, query, tab, recent, tone])

  return {
    shown,
    tab,
    openTab(next: number | 'recent') {
      setQuery('')
      setTab(next)
      setRecent(readRecentEmoji(recentAt))
    },
    query,
    setQuery,
    tone,
    chooseTone(next: number) {
      saveTone(next)
      setTone(next)
    },
    /** One of those shown was picked: it is the most recent one now. */
    picked(emoji: string) {
      rememberEmoji(recentAt, emoji)
      if (!still) setRecent(readRecentEmoji(recentAt))
    },
  }
}
