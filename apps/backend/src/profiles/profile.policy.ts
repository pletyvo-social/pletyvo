import { Policy } from '@nestjs/authorization';
import type { Viewer } from '../common/viewer.js';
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

  /**
   * Record ability: the owner and their friends (`friend`), here or on
   * another server, always; otherwise as the owner's settings say.
   */
  view(
    viewer: Viewer | null,
    profile: { actorId: string; profileVisibility: ProfileVisibility },
    friend = false,
  ): boolean {
    if (viewer && (friend || viewer.actorId === profile.actorId)) return true;
    switch (profile.profileVisibility) {
      case 'everyone':
        return true;
      case 'signed_in':
        // Someone of another server sees what an anonymous visitor sees.
        return !!viewer?.id;
      case 'friends':
        return false;
    }
  }

  /**
   * Record ability: finding the person, to ask them to be friends or write
   * to them. Whoever sees the profile, and anyone signed in here: they see
   * the name of a person whose profile is for friends only.
   */
  meet(
    viewer: Viewer | null,
    profile: { actorId: string; profileVisibility: ProfileVisibility },
    friend = false,
  ): boolean {
    return !!viewer?.id || this.view(viewer, profile, friend);
  }
}
