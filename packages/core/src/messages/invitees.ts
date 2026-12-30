import { api } from '@pletyvo/api-client/api'
import type { ActorSummary, FriendView, Page, PersonResult } from '@pletyvo/types'
import { useState } from 'react'
import { useRead } from '../query/useRead'
import { searchPaths } from '../search'
import { useSettled } from '../useSettled'

/** Wait this long after the last keystroke before looking people up; longer before asking another server. */
const SEARCH_DELAY = 300
const ADDRESS_DELAY = 600
const PAGE = 50
/** As many friends to choose from are enough; the rest are found by name. */
const ENOUGH = 20

/** Friends who are not in the group, as many pages of them as it takes to have enough. */
async function friendsOutside(inIt: ReadonlySet<string>): Promise<ActorSummary[]> {
  const friends: ActorSummary[] = []
  let cursor: string | null = null
  do {
    const params = new URLSearchParams({ limit: String(PAGE), ...(cursor && { cursor }) })
    const page: Page<FriendView> = await api<Page<FriendView>>(`/friends?${params}`)
    friends.push(...page.items.map((friend) => friend.actor).filter((actor) => !inIt.has(actor.url)))
    cursor = page.nextCursor
  } while (cursor && friends.length < ENOUGH)
  return friends
}

/** Anyone known to this server by that name, friends first. */
async function anyoneCalled(name: string): Promise<ActorSummary[]> {
  const { items } = await api<Page<PersonResult>>(`${searchPaths.people(name)}&limit=${PAGE}`)
  const isFriend = ({ friendship }: PersonResult) => Number(friendship === 'friends')
  return items
    .filter(({ self }) => !self)
    .sort((a, b) => isFriend(b) - isFriend(a))
    .map(({ actor }) => actor)
}

const isAddress = (query: string) => query.lastIndexOf('@') > 0

async function find(query: string, inIt: ReadonlySet<string>): Promise<ActorSummary[]> {
  if (isAddress(query)) return [(await api<PersonResult>(searchPaths.address(query))).actor]
  return query ? anyoneCalled(query) : friendsOutside(inIt)
}

/**
 * People to invite into a group chat, looked up once typing pauses: friends
 * while `query` is empty, anyone of this server by name, or the one at an
 * address (`@name@server`). `inIt`: who is in the group, by `url`; among
 * those found by name or address they may still be.
 */
export function useInvitees(query: string, inIt: ReadonlySet<string>) {
  const asked = useSettled(query, isAddress(query) ? ADDRESS_DELAY : query ? SEARCH_DELAY : 0)
  const { loaded, restart } = useRead(asked === null ? null : ['invitees', asked], () => find(asked!, inIt))
  const [found, setFound] = useState<{ asked: string; people: ActorSummary[] } | null>(null)
  const [failed, setFailed] = useState<{ asked: string; error: unknown } | null>(null)
  if (loaded.status === 'ready' && found?.people !== loaded.data) {
    setFound({ asked: asked!, people: loaded.data })
    setFailed(null)
  }
  if (loaded.status === 'failed' && failed?.error !== loaded.error) setFailed({ asked: asked!, error: loaded.error })
  return {
    /** Who was found last, and by which query: they stay while others are looked up. */
    found,
    /** Why `query` found nobody when it was asked last; null unless it failed. */
    error: failed?.asked === query ? failed.error : null,
    retry: () => {
      setFailed(null)
      restart()
    },
  }
}
