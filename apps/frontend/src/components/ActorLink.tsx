import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useMyProfile } from '../lib/myProfile'
import { serverOf, type ActorSummary } from '../lib/views'

type Props = { actor: ActorSummary; className?: string; title?: string; children: ReactNode }

/**
 * A person's or group's page: in the app when they're on this server
 * (`/me` for the viewer), else their own server's page.
 */
export function ActorLink({ actor, className, title, children }: Props) {
  const { profile: mine } = useMyProfile()
  const local = actor.username && serverOf(actor.handle) === serverOf(mine.handle)
  if (!local) {
    return (
      <a href={actor.url} className={className} title={title} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  }
  const to = actor.type === 'group' ? `/g/${actor.username}` : actor.handle === mine.handle ? '/me' : `/u/${actor.username}`
  return (
    <Link to={to} className={className} title={title}>
      {children}
    </Link>
  )
}
