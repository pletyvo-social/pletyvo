import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useMyProfile } from '../lib/myProfile'
import { actorPath, serverOf, type ActorSummary } from '../lib/views'

type Props = { actor: ActorSummary; className?: string; title?: string; children: ReactNode }

/**
 * A person's or group's page: in the app when they're on this server
 * (`/me` for the viewer), and for a group of another server (asked there
 * through this one; the group page links to its own page, passed along,
 * when its server takes no members from here); else their own server's
 * page.
 */
export function ActorLink({ actor, className, title, children }: Props) {
  const { profile: mine } = useMyProfile()
  const here = serverOf(actor.handle) === serverOf(mine.handle)
  const local = actor.username && (actor.type === 'group' || here)
  if (!local) {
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
