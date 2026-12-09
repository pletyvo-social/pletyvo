import { Policy } from '@nestjs/authorization';
import type { WallPolicy } from '../profiles/profile-options.js';
import type { User } from '../users/user.entity.js';
import { OPEN_VISIBILITIES, type PostVisibility } from './post-options.js';

interface PostRecord {
  authorActorId: string;
  wallActorId: string;
  visibility: PostVisibility;
}

/** Who may write, read, change and delete posts on people's walls. */
@Policy()
export class PostPolicy {
  /**
   * Posting on a person's wall, as its owner set it: `owner_only`, the
   * owner; `signed_in`, anyone signed in; `nobody_else`, nobody, the owner
   * neither. (Group walls go by membership, from stage 5.)
   */
  writeOnWall(
    user: User,
    wall: { actorId: string; wallPolicy: WallPolicy },
  ): boolean {
    switch (wall.wallPolicy) {
      case 'nobody_else':
        return false;
      case 'owner_only':
        return user.actorId === wall.actorId;
      case 'signed_in':
        return true;
    }
  }

  /** Reading one post on a wall the viewer can see; the SQL twin is `whereVisible()`. */
  view(viewer: User | null, post: PostRecord): boolean {
    if (OPEN_VISIBILITIES.includes(post.visibility)) return true;
    return viewer !== null && isAuthorOrWallOwner(viewer, post);
  }

  /** Only the author changes what they wrote. */
  edit(user: User, post: PostRecord): boolean {
    return user.actorId === post.authorActorId;
  }

  /** The author, or the owner of the wall it's on. */
  delete(user: User, post: PostRecord): boolean {
    return isAuthorOrWallOwner(user, post);
  }
}

function isAuthorOrWallOwner(user: User, post: PostRecord): boolean {
  return (
    user.actorId === post.authorActorId || user.actorId === post.wallActorId
  );
}
