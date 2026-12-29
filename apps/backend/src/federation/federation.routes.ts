import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { InboxContext, NodeInfo } from '@fedify/fedify';
import {
  Accept,
  Activity,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Follow,
  Invite,
  Like,
  Note,
  Reject,
  Remove,
  TentativeAccept,
  TentativeReject,
  Undo,
  Update,
} from '@fedify/vocab';
import { IsNull, Repository } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { Registration } from '../instance/registration.js';
import { User } from '../users/user.entity.js';
import { skipBlockedActors } from './blocked-actors.js';
import { FederatedActors } from './federated-actors.service.js';
import { FederatedPosts } from './federated-posts.service.js';
import { OUTBOX } from './federation-names.js';
import { FederationService } from './federation.service.js';
import { InboxHandlers } from './inbox.handlers.js';
import { RemoteGroupNotices } from './remote-group-notices.js';
import { RemoteGroupMemberships } from './remote-group-memberships.js';
import { RemoteGroupChatNotices } from './remote-group-chat-notices.js';
import { RemoteMessages } from './remote-messages.js';
import { RemoteActorUpdates } from './remote-actor-updates.js';
import { RemotePosts } from './remote-posts.js';
import { SOFTWARE } from './software.js';

/**
 * What Fedify answers, at the addresses of docs/urls.md. Actors are routed
 * as `/{+identifier}`, the identifier being `users/{name}` or
 * `groups/{slug}` (actor-identifier.ts), so both keep their addresses under
 * Fedify's one actor route. Every dispatcher answers null (404) for what
 * other servers may not see (FederatedActors, whereFederable), and serves
 * a post for friends to them alone (FederatedPosts.object()). The one
 * exception is the actor of a person other servers may not see: its keys
 * alone, which check what still ends what they started, and its inbox,
 * where such endings arrive (Fedify takes nothing at the inbox of an actor
 * it can't find). WebFinger still finds nobody by their name.
 */
@Injectable()
export class FederationRoutes implements OnModuleInit {
  constructor(
    private readonly service: FederationService,
    private readonly actors: FederatedActors,
    private readonly posts: FederatedPosts,
    private readonly inbox: InboxHandlers,
    private readonly remotePosts: RemotePosts,
    private readonly remoteActorUpdates: RemoteActorUpdates,
    private readonly remoteMessages: RemoteMessages,
    private readonly groupChatNotices: RemoteGroupChatNotices,
    private readonly remoteGroups: RemoteGroupMemberships,
    private readonly notices: RemoteGroupNotices,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly config: ConfigService<Env, true>,
    private readonly registration: Registration,
    private readonly blocks: FederationBlocks,
  ) {}

  onModuleInit(): void {
    const { federation } = this.service;

    federation
      .setActorDispatcher('/{+identifier}', async (ctx, identifier) => {
        const actor = await this.actors.find(identifier, { withHidden: true });
        return actor && this.actors.document(ctx, actor);
      })
      // WebFinger: acct:{name}@{domain}, people and groups alike.
      .mapHandle((_ctx, name) => this.actors.identifierOfName(name))
      .setKeyPairsDispatcher((_ctx, identifier) =>
        this.actors.keyPairs(identifier),
      );

    // How many follow the actor; who they are isn't listed.
    federation
      .setFollowersDispatcher(
        '/{+identifier}/followers',
        async (_ctx, identifier) =>
          (await this.actors.find(identifier)) ? { items: [] } : null,
      )
      .setCounter(async (_ctx, identifier) => {
        const actor = await this.actors.find(identifier);
        return actor && this.actors.followerCount(actor);
      });

    // Fedify's own outbox route takes a single path segment; a custom
    // collection takes ours, `users/{name}/outbox` and `groups/{slug}/outbox`.
    federation
      .setOrderedCollectionDispatcher(
        OUTBOX,
        Activity,
        '/{+identifier}/outbox',
        async (ctx, { identifier }, cursor) => {
          const owner = await this.actors.find(identifier);
          return owner && this.posts.outbox(ctx, owner, cursor ?? '');
        },
      )
      // Paged: the collection itself holds the count and a link to page one.
      // Null for an actor others can't see, which makes the collection a 404.
      .setFirstCursor(async (_ctx, { identifier }) =>
        (await this.actors.find(identifier)) ? '' : null,
      )
      .setCounter(async (_ctx, { identifier }) => {
        const owner = await this.actors.find(identifier);
        return owner && this.posts.outboxCount(owner);
      });

    federation.setObjectDispatcher(Note, '/posts/{id}', (ctx, { id }) =>
      this.posts.object(ctx, id),
    );

    // Every activity goes through this first: one by an actor of a blocked
    // server is ignored, whoever passed it on.
    const unlessBlocked = <T extends Activity>(
      handler: (ctx: InboxContext<void>, activity: T) => Promise<void> | void,
    ) =>
      skipBlockedActors<T>(
        (url) => this.blocks.isBlockedUrl(url),
        (activity, reason) => this.inbox.ignore(activity, reason),
        handler,
      );
    federation
      .setInboxListeners('/{+identifier}/inbox', '/inbox')
      .on(
        Follow,
        unlessBlocked((ctx, follow) => this.inbox.follow(ctx, follow)),
      )
      // An encrypted message (RemoteMessages) first, here and below: what
      // is none goes on to what it was before there were any.
      .on(
        Accept,
        unlessBlocked(async (ctx, accept) => {
          if (await this.remoteMessages.accepted(ctx, accept)) return;
          // A group of another server approving a request of a person here.
          if (await this.remoteGroups.accepted(ctx, accept)) return;
          await this.inbox.accept(ctx, accept);
        }),
      )
      .on(
        Reject,
        unlessBlocked(async (ctx, reject) => {
          if (await this.remoteGroups.rejected(ctx, reject)) return;
          await this.inbox.reject(ctx, reject);
        }),
      )
      // Memberships of people here in groups of other Pletyvo servers.
      .on(
        Invite,
        unlessBlocked((ctx, invite) => this.remoteGroups.invited(ctx, invite)),
      )
      .on(
        Remove,
        unlessBlocked(async (ctx, remove) => {
          // A comment of someone here, taken off a post there.
          if (await this.remotePosts.commentRemoved(remove)) return;
          await this.remoteGroups.removed(ctx, remove);
        }),
      )
      // Subtypes of the two above, which would reach their listeners: a
      // tentative answer is no answer yet.
      .on(
        TentativeAccept,
        unlessBlocked((_ctx, activity) => this.inbox.ignore(activity)),
      )
      .on(
        TentativeReject,
        unlessBlocked((_ctx, activity) => this.inbox.ignore(activity)),
      )
      .on(
        Like,
        unlessBlocked((ctx, like) => this.inbox.like(ctx, like)),
      )
      // A reaction to an encrypted message first, as above; else to a comment.
      .on(
        EmojiReact,
        unlessBlocked(async (ctx, react) => {
          if (!(await this.remoteMessages.reacted(ctx, react)))
            await this.inbox.emojiReact(ctx, react);
        }),
      )
      .on(
        Undo,
        unlessBlocked((ctx, undo) => this.inbox.undo(ctx, undo)),
      )
      // Posts of people on other servers.
      .on(
        Create,
        unlessBlocked(async (ctx, create) => {
          if (!(await this.remoteMessages.created(ctx, create)))
            await this.remotePosts.created(ctx, create);
        }),
      )
      .on(
        Update,
        unlessBlocked(async (ctx, update) => {
          if (await this.groupChatNotices.told(ctx, update)) return;
          if (await this.remoteGroups.roleChanged(ctx, update)) return;
          if (!(await this.remoteActorUpdates.updated(ctx, update)))
            await this.remotePosts.updated(ctx, update);
        }),
      )
      .on(
        Delete,
        unlessBlocked(async (ctx, activity) => {
          if (!(await this.remoteMessages.deleted(ctx, activity)))
            await this.remotePosts.deleted(ctx, activity);
        }),
      )
      // What a group of another server tells a member of it here.
      .on(
        Announce,
        unlessBlocked((ctx, announce) => this.notices.announced(ctx, announce)),
      )
      .on(
        Activity,
        unlessBlocked((_ctx, activity) => this.inbox.ignore(activity)),
      )
      .onError((_ctx, error) => this.inbox.failed(error));

    federation.setNodeInfoDispatcher('/nodeinfo/2.1', () => this.nodeInfo());
  }

  /** Counts only: nothing about anyone in particular. */
  private async nodeInfo(): Promise<NodeInfo> {
    const [users, posts] = await Promise.all([
      this.users.countBy({ disabledAt: IsNull() }),
      this.posts.count(),
    ]);
    return {
      software: {
        name: SOFTWARE.name,
        version: SOFTWARE.version,
        repository: new URL(SOFTWARE.repository),
      },
      protocols: ['activitypub'],
      // ALLOW_NEW_USERS, as the sign-up route and GET /api/v1/instance have it.
      openRegistrations: this.registration.open,
      usage: {
        users: { total: users },
        localPosts: posts,
        localComments: 0,
      },
      metadata: {
        nodeName: this.config.get('INSTANCE_NAME', { infer: true }),
        // People of other Pletyvo servers may be members of groups here,
        // and people here of groups there; this server answers for its
        // people's profiles, and its people take part in encrypted group
        // chats of other servers (GroupPeers reads it).
        pletyvo: { groupMembers: 3, profiles: 1, groupChats: 1 },
      },
    };
  }
}
