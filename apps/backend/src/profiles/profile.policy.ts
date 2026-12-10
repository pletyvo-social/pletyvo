import { Policy } from '@nestjs/authorization';
import type { User } from '../users/user.entity.js';
import type { ProfileVisibility } from './profile-options.js';

/** Who may see and change a person's profile. */
@Policy()
export class ProfilePolicy {
  /**
   * Route ability for `PATCH /profiles/:username`: `me`, or the user's own
   * username in any case. Anyone else's is a 403.
   */
  edit(user: User | null, username: string): boolean {
    const own = user?.actor?.username;
    return !!own && (username === 'me' || username.toLowerCase() === own);
  }

  /** Record ability: the owner always; otherwise as the owner's settings say. */
  view(
    viewer: User | null,
    profile: { actorId: string; profileVisibility: ProfileVisibility },
  ): boolean {
    if (viewer && viewer.actorId === profile.actorId) return true;
    return profile.profileVisibility === 'everyone' || viewer !== null;
  }
}
