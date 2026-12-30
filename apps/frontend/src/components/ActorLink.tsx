import { useMyProfile } from '@pletyvo/core/myProfile'
import { actorPath, serverOf } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

type Props = { actor: ActorSummary; className?: string; title?: string; children: ReactNode }

/**
 * A person's or group's page: in the app when they're on this server
 * (`/me` for the viewer), and for a person or group of another server, by
 * their address (asked there through this one; the group page links to
 * its own page, passed along, when its server takes no members from here);
 * else, for a persona of another server, its own server's page.
 */
export function ActorLink({ actor, className, title, children }: Props) {
  const { profile: mine } = useMyProfile()
  const here = serverOf(actor.handle) === serverOf(mine.handle)
  const inApp = actor.username && (here || actor.type === 'group' || (actor.type === 'person' && actor.handle))
  if (!inApp) {
    return (
      <a href={actor.url} className={className} title={title} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  }
  return (
    <Link
      to={actorPath(actor, mine.handle)}
      state={here ? undefined : { url: actor.url }}
      className={className}
      title={title}
    >
      {children}
    </Link>
  )
}
