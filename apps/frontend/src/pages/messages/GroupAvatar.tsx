import { initialOf } from '@pletyvo/core/myProfile'
import { avatarColorOf } from '@pletyvo/core/views'
import type { GroupProfile } from '@pletyvo/e2ee'
import { Avatar } from '../../components/Avatar'

/** A group chat's picture, or the letter of its name: square, as every group's here. `id`: what its colour goes by. */
export function GroupAvatar({ id = '', profile, size }: { id?: string; profile: GroupProfile | null; size: number }) {
  return (
    <Avatar
      initial={profile?.name.trim() ? initialOf(profile.name) : '#'}
      color={avatarColorOf(id)}
      src={profile?.avatar ?? undefined}
      size={size}
      shape="square"
    />
  )
}
