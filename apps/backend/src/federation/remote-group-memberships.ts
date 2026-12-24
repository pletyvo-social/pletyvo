import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import type { InboxContext } from '@fedify/fedify';
import {
  type Accept,
  type Activity,
  Invite,
  isActor,
  Join,
  type Reject,
  type Remove,
  type Update,
} from '@fedify/vocab';
import { type DataSource, type EntityManager, IsNull } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { GroupMember } from '../groups/group-member.entity.js';
import { GROUP_EVENTS, type GroupEvent } from '../groups/group.events.js';
import { RemoteGroup } from '../groups/remote-group.entity.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { deletePost } from '../posts/delete-post.js';
import { POST_EVENTS, type PostEvent } from '../posts/post.events.js';
import { Post } from '../posts/post.entity.js';
import { FederatedActors } from './federated-actors.service.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { GroupPeers } from './group-peers.js';
import { InboxHandlers } from './inbox.handlers.js';
import {
  MembershipCopies,
  type MembershipRef,
  readMembershipRef,
} from './membership-copies.js';
import { toRemoteActor } from './remote-actor.js';

/**
 * What a group on another Pletyvo server tells this one about a person
 * here (GroupMembershipFederation there): invited (`Invite`), a request
 * approved (`Accept` of their `Join`), a request refused or an invitation
 * taken back (`Reject` of the `Join` or the `Invite`), removed (`Remove`).
 * This server keeps its own people's copy of their membership by these,
 * in `group_members`, so its lists, notifications and the reading of the
 * group's posts here (whereVisible) work as for a group here; the group's
 * server decides everything. Taken only from the group's own actor (whose
 * key signed it, Fedify checks), about a person here.
 *
 * Once nobody here is an active member of a group, its posts for members
 * kept here go, with its card (`forget()`): its server sends them to the
 * servers of its members alone, so none would reach here any more.
 */
@Injectable()
export class RemoteGroupMemberships {
  constructor(
    private readonly inbox: InboxHandlers,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly urls: InstanceUrls,
    private readonly peers: GroupPeers,
    private readonly activity: ActivityLog,
    private readonly events: EventEmitter2,
    private readonly copies: MembershipCopies,
    @InjectDataSource() private readonly db: DataSource,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
  ) {}

  /** An invitation for a person here: kept as their invitation, and they are told. */
  async invited(ctx: InboxContext<void>, invite: Invite): Promise<void> {
    const group = await this.groupOf(ctx, invite);
    if (!group) return;
    // Only from a server that says it takes members of its groups from
    // here (else nobody here could answer it); asked again later when silent.
    const peer = await this.peers.status(group.domain!);
    if (peer === 'no')
      return this.inbox.ignore(invite, 'its server takes no group members');
    if (peer === 'unknown') throw new Error('The group’s server is silent');
    if (invite.objectId?.href !== group.uri)
      return this.inbox.ignore(invite, 'it invites to something else');
    const person = await this.localPerson(ctx, invite.targetId);
    if (!person) return this.inbox.ignore(invite, 'it is for nobody here');
    const applied = await this.copies.apply(
      { groupActorId: group.id, memberActorId: person.id },
      { status: 'invited', joinedAt: null, ref: refOf(invite, group) },
      // Only a new one: never over a request or a membership that stands.
      (step) => step !== 'update',
    );
    if (!applied)
      return this.inbox.ignore(
        invite,
        'they are in touch with the group already, or it ended since',
      );
    // An earlier membership, whose Remove never came: it ended.
    if (applied.before) await this.dropped(applied.before);
    this.activity.record('federation.group_invited', {
      actorId: person.id,
      groupId: group.id,
    });
    this.emit(GROUP_EVENTS.invited, group, person, applied.after.id);
  }

  /**
   * An Accept of a person here's Join: their request approved. False when
   * it is about no group membership (RemoteMessages, InboxHandlers take it).
   */
  async accepted(ctx: InboxContext<void>, accept: Accept): Promise<boolean> {
    const join = await this.objectOf(ctx, accept, Join);
    if (!join) return false;
    const group = await this.groupOf(ctx, accept);
    if (!group || join.objectId?.href !== group.uri) return true;
    const person = await this.localPerson(ctx, join.actorId, {
      withHidden: true,
    });
    if (!person) return true;
    const applied = await this.copies.apply(
      { groupActorId: group.id, memberActorId: person.id },
      { status: 'active', joinedAt: null, ref: refOf(accept, group) },
      (_step, copy) => copy?.status === 'pending',
    );
    if (!applied) {
      this.inbox.ignore(accept, 'they asked nothing, or are in already');
      return true;
    }
    this.activity.record('federation.group_approved', {
      actorId: person.id,
      groupId: group.id,
    });
    this.emit(GROUP_EVENTS.approved, group, person, applied.after.id);
    return true;
  }

  /**
   * A Reject of a person here's Join (a request refused) or of the group's
   * Invite (taken back): that row goes. False when it is about no group
   * membership.
   */
  async rejected(ctx: InboxContext<void>, reject: Reject): Promise<boolean> {
    const object =
      (await this.objectOf(ctx, reject, Join)) ??
      (await this.objectOf(ctx, reject, Invite));
    if (!object) return false;
    const group = await this.groupOf(ctx, reject);
    if (!group) return true;
    const [personUri, status] =
      object instanceof Join
        ? [object.actorId, 'pending' as const]
        : [object.targetId, 'invited' as const];
    if (object.objectId?.href !== group.uri) return true;
    const person = await this.localPerson(ctx, personUri, {
      withHidden: true,
    });
    if (!person) return true;
    await this.end(group, person, refOf(reject, group), [status]);
    return true;
  }

  /**
   * A person here removed from the group (kicked or banned): their row
   * goes, whatever it was, unless it is of a later membership.
   */
  async removed(ctx: InboxContext<void>, remove: Remove): Promise<void> {
    const group = await this.groupOf(ctx, remove);
    if (!group) return;
    if (remove.targetId?.href !== group.uri)
      return this.inbox.ignore(remove, 'it removes from something else');
    const person = await this.localPerson(ctx, remove.objectId, {
      withHidden: true,
    });
    if (!person) return this.inbox.ignore(remove, 'it is about nobody here');
    await this.end(group, person, refOf(remove, group), [
      'active',
      'pending',
      'invited',
    ]);
  }

  /**
   * The group's Update for a person here: their role there changed, which
   * RemoteGroupsService reads again there. False when it is none (an actor's
   * or a post's), which RemoteActorUpdates and RemotePosts take.
   */
  async roleChanged(ctx: InboxContext<void>, update: Update): Promise<boolean> {
    const { actorId, objectId, targetId } = update;
    if (!actorId || !targetId || objectId?.href !== actorId.href) return false;
    const group = await this.actors.findRemote(actorId.href);
    const person = await this.localPerson(ctx, targetId, { withHidden: true });
    if (group?.type !== 'group' || !person) return false;
    const copy = await this.db.manager.findOneBy(GroupMember, {
      groupActorId: group.id,
      memberActorId: person.id,
    });
    if (!copy)
      this.inbox.ignore(update, 'they are not in touch with the group');
    else this.emit(GROUP_EVENTS.roleChangedThere, group, person, copy.id);
    return true;
  }

  /**
   * Once nobody here is an active member of the group `groupActorId`, its
   * posts for members kept here go (as their deletion takes them:
   * comments, likes, what was told about them), with its card. The ids of
   * the posts deleted; `post.deleted` goes for each.
   */
  async forget(groupActorId: string): Promise<string[]> {
    const gone = await this.db.transaction(async (manager) => {
      // Held: a membership that starts meanwhile comes first or waits.
      await manager.query('SELECT id FROM actors WHERE id = $1 FOR UPDATE', [
        groupActorId,
      ]);
      if (await this.memberHere(manager, groupActorId)) return [];
      const posts = await manager.findBy(Post, {
        wallActorId: groupActorId,
        visibility: 'followers',
        replyToPostId: IsNull(),
        deletedAt: IsNull(),
      });
      const deleted: string[] = [];
      for (const post of posts) {
        // What people here wrote comes back with their own words.
        await manager.query(
          `UPDATE posts SET forgotten_source = COALESCE(content_source, '')
            WHERE (id = $1 OR reply_to_post_id = $1) AND deleted_at IS NULL
              AND author_actor_id IN (SELECT id FROM actors WHERE domain IS NULL)`,
          [post.id],
        );
        if (await deletePost(manager, post)) deleted.push(post.id);
      }
      const anyone = await manager.existsBy(GroupMember, {
        groupActorId,
      });
      if (!anyone) await manager.delete(RemoteGroup, { actorId: groupActorId });
      return deleted;
    });
    for (const postId of gone)
      this.events.emit(POST_EVENTS.deleted, { postId } satisfies PostEvent);
    return gone;
  }

  /**
   * A copy of a membership this server deleted itself, or one no longer
   * active (RemoteGroupsService, as the group's server answered), as `row`
   * was: who it told is told it ended, and the group's posts for members go
   * when it was the last member here.
   */
  async dropped(row: GroupMember): Promise<void> {
    const group = await this.actors.findById(row.groupActorId);
    const person = await this.actors.findById(row.memberActorId);
    if (group && person) {
      if (row.status === 'pending' || row.status === 'invited')
        this.emit(GROUP_EVENTS.withdrawn, group, person, row.id);
      this.emit(GROUP_EVENTS.accessChanged, group, person, row.id);
    }
    await this.forget(row.groupActorId);
  }

  /**
   * Deletes the person's row of the membership `ref` (or an earlier one);
   * when none is named, their row if it has one of `statuses`. Tells who
   * it told, and forgets the group's posts when it was the last member
   * here; forgets them too when the row is gone already (a Remove sent
   * again).
   */
  private async end(
    group: Actor,
    person: Actor,
    ref: MembershipRef | null,
    statuses: GroupMember['status'][],
  ): Promise<void> {
    const row = await this.copies.end(
      { groupActorId: group.id, memberActorId: person.id },
      { id: ref?.id, statuses },
    );
    // Gone already (a retry, or stopped before what followed): what it
    // left behind goes all the same. (Nothing, while anyone here is in.)
    if (!row) {
      await this.forget(group.id);
      return;
    }
    this.activity.record('federation.group_membership_ended', {
      actorId: person.id,
      groupId: group.id,
    });
    if (row.status === 'pending' || row.status === 'invited')
      this.emit(GROUP_EVENTS.withdrawn, group, person, row.id);
    this.emit(GROUP_EVENTS.accessChanged, group, person, row.id);
    await this.forget(group.id);
  }

  private memberHere(
    manager: EntityManager,
    groupActorId: string,
  ): Promise<boolean> {
    return manager.existsBy(GroupMember, { groupActorId, status: 'active' });
  }

  /**
   * The group the activity is by: a Group of another server, stored here
   * (or refreshed); null (logged) for anything else.
   */
  private async groupOf(
    ctx: InboxContext<void>,
    activity: Activity,
  ): Promise<Actor | null> {
    const actor = await activity.getActor({
      documentLoader: ctx.documentLoader,
    });
    if (!isActor(actor) || actor.id?.href !== activity.actorId?.href) {
      this.inbox.ignore(activity, 'its actor is unknown');
      return null;
    }
    const input = await toRemoteActor(
      actor,
      ctx.documentLoader,
      this.settings.allowInsecure,
    );
    if (!input || input.type !== 'group' || input.domain === this.urls.domain) {
      this.inbox.ignore(activity, 'its actor is no group of another server');
      return null;
    }
    return this.actors.upsertRemote(input);
  }

  /**
   * A person here whom `uri` names, if other servers may see them; with
   * `withHidden`, one who hid their profile too: what answers or ends
   * something they started there (their request, their membership) still
   * reaches them.
   */
  private async localPerson(
    ctx: InboxContext<void>,
    uri: URL | null,
    { withHidden = false }: { withHidden?: boolean } = {},
  ): Promise<Actor | null> {
    const parsed = uri && ctx.parseUri(uri);
    if (parsed?.type !== 'actor') return null;
    const found = await this.federated.find(parsed.identifier, {
      withHidden,
    });
    return found?.actor.type === 'person' ? found.actor : null;
  }

  /** The activity's object if it is of `type`, embedded or fetched; null otherwise. */
  private async objectOf<T>(
    ctx: InboxContext<void>,
    activity: Accept | Reject,
    type: abstract new (...args: never[]) => T,
  ): Promise<T | null> {
    try {
      const object = await activity.getObject({
        documentLoader: ctx.documentLoader,
      });
      return object instanceof type ? object : null;
    } catch {
      return null;
    }
  }

  private emit(
    name: string,
    group: Actor,
    person: Actor,
    membershipId: string,
  ): void {
    this.events.emit(name, {
      groupId: group.id,
      membershipId,
      actorId: group.id,
      memberActorId: person.id,
    } satisfies GroupEvent);
  }
}

/** The membership the group's activity is about; null when it names none (an older server). */
function refOf(activity: Activity, group: Actor): MembershipRef | null {
  return readMembershipRef(group.uri, activity.instrumentId?.href);
}
