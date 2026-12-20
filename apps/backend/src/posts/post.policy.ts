import { Policy } from '@nestjs/authorization';
import {
  atLeast,
  canPostInGroup,
  canWriteAsGroup,
  type GroupPostPolicy,
  type GroupRole,
} from '../groups/group-options.js';
import { canPostOnWall, type WallPolicy } from '../profiles/profile-options.js';
import type { Viewer } from '../common/viewer.js';
import { OPEN_VISIBILITIES, type PostVisibility } from './post-options.js';

export interface PostRecord {
  stickerId?: string | null;
  authorActorId: string;
  wallActorId: string;
  visibility: PostVisibility;
  replyToPostId?: string | null;
  /** Who wrote it, when its author is a persona of theirs or the group. */
  postedByActorId?: string | null;
  /** Its author is a persona its owner deleted: what it wrote is theirs no more. */
  personaDeleted?: boolean;
  /**
   * Written as the group whose wall it's on: whether that group lets
   * members who aren't moderators write as it (now).
   */
  membersWriteAsGroup?: boolean;
}

/**
 * What decides who posts on a wall: a person's own setting, or a group's
 * post policy and the user's role there (null: not an active member).
 */
export type WallRules =
  | { type: 'person'; actorId: string; wallPolicy: WallPolicy }
  | { type: 'group'; postPolicy: GroupPostPolicy; role: GroupRole | null };

/**
 * Who may write, read, change and delete posts on walls. Where a post's wall
 * is a group, `role` is the user's role there as an active member, else null.
 */
@Policy()
export class PostPolicy {
  /**
   * Posting on a person's wall, as its owner set it: `owner_only`, the
   * owner; `signed_in`, anyone signed in; `nobody_else`, nobody, the owner
   * neither. On a group's wall: its members, or its admins and owners.
   */
  writeOnWall(user: Viewer, wall: WallRules): boolean {
    if (wall.type === 'group')
      return canPostInGroup(wall.role, wall.postPolicy);
    return canPostOnWall(wall.wallPolicy, user.actorId === wall.actorId);
  }

  /**
   * Reading one post on a wall the viewer can see: open ones, or
   * `followers` ones as their author, the wall's owner, a friend of the
   * wall's owner (`friend`) when the owner wrote it on their own wall (not
   * what others wrote there for the owner alone), or a member of the wall's
   * group. The SQL twin is `whereVisible()`.
   */
  view(
    viewer: Viewer | null,
    post: PostRecord,
    role: GroupRole | null,
    friend = false,
  ): boolean {
    if (OPEN_VISIBILITIES.includes(post.visibility)) return true;
    return (
      viewer !== null &&
      (viewer.actorId === post.authorActorId ||
        viewer.actorId === post.wallActorId ||
        role !== null ||
        (friend && post.authorActorId === post.wallActorId))
    );
  }

  /**
   * Commenting on a post the user can read: on a person's wall, anyone
   * signed in; on a group's, its active members (`role`).
   */
  comment(
    _user: Viewer,
    wallType: 'person' | 'group',
    role: GroupRole | null,
  ): boolean {
    return wallType === 'person' || role !== null;
  }

  /**
   * Sharing a post on one's own wall: only a public post, which anyone who
   * sees the sharer's wall may read too; never a comment.
   */
  share(_user: Viewer, post: PostRecord): boolean {
    return post.visibility === 'public' && !post.replyToPostId;
  }

  /**
   * Only who wrote it changes it: its author, or the person behind the
   * persona it was written as. What the group wrote, its moderators and up
   * change (`role` in the group whose wall it's on): who wrote it too, but
   * only while they may still write as the group.
   */
  edit(user: Viewer, post: PostRecord, role: GroupRole | null): boolean {
    if (post.replyToPostId && post.stickerId) return false;
    if (writtenAsGroup(post)) return groupVoiceChanges(user, post, role);
    return isWriter(user, post);
  }

  /**
   * Pinning a post to the top of its group's wall, or unpinning it: one
   * written as the group, not a comment, by the group's moderators and up.
   */
  pin(
    _user: Viewer,
    post: PostRecord,
    wallType: 'person' | 'group',
    role: GroupRole | null,
  ): boolean {
    return (
      wallType === 'group' &&
      !post.replyToPostId &&
      post.authorActorId === post.wallActorId &&
      atLeast(role, 'moderator')
    );
  }

  /**
   * Who wrote it, the owner of the wall it's on, or the group's moderators
   * and up. The same for a comment: it sits on its post's wall.
   */
  delete(user: Viewer, post: PostRecord, role: GroupRole | null): boolean {
    if (writtenAsGroup(post)) return groupVoiceChanges(user, post, role);
    return isAuthorOrWallOwner(user, post) || atLeast(role, 'moderator');
  }
}

/** Written by someone as the group whose wall it's on. */
function writtenAsGroup(post: PostRecord): boolean {
  return !!post.postedByActorId && post.authorActorId === post.wallActorId;
}

/**
 * What the group wrote: its moderators and up change it, and who wrote it
 * while they may still write as the group.
 */
function groupVoiceChanges(
  user: Viewer,
  post: PostRecord,
  role: GroupRole | null,
): boolean {
  return (
    atLeast(role, 'moderator') ||
    (user.actorId === post.postedByActorId &&
      canWriteAsGroup(role, !!post.membersWriteAsGroup))
  );
}

/**
 * The author, or the person who wrote it as a persona or as the group; for
 * a persona they deleted, nobody.
 */
function isWriter(user: Viewer, post: PostRecord): boolean {
  return (
    user.actorId === post.authorActorId ||
    (!!post.postedByActorId &&
      !post.personaDeleted &&
      user.actorId === post.postedByActorId)
  );
}

function isAuthorOrWallOwner(user: Viewer, post: PostRecord): boolean {
  return isWriter(user, post) || user.actorId === post.wallActorId;
}
