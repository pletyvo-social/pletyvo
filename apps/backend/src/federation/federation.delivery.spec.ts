import type { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { Logger } from '@nestjs/common';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import type { Mock } from 'vitest';
import type { Activity } from '@fedify/vocab';
import type { Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import type { FollowsService } from '../follows/follows.service.js';
import type { Post } from '../posts/post.entity.js';
import type { FederatedActors } from './federated-actors.service.js';
import {
  type FederatedPosts,
  ReadersGoneError,
  ReadersUnknownError,
} from './federated-posts.service.js';
import { FederationDelivery } from './federation.delivery.js';
import type { FederationService } from './federation.service.js';
import { FederationHandOffs } from './hand-offs.js';

const row = {
  id: 'p1',
  uri: 'https://pletyvo.test/posts/p1',
  authorActorId: 'a1',
  wallActorId: 'a1',
  visibility: 'public',
};
const live = { ...row, deletedAt: null } as Post;
const deleted = { ...row, deletedAt: new Date() } as Post;
const author = { identifier: 'olena', actor: { id: 'a1', type: 'person' } };
type Follower = {
  uri: string;
  inboxUrl: string;
  sharedInboxUrl: string | null;
};
const follower: Follower = {
  uri: 'https://remote.test/users/r',
  inboxUrl: 'https://remote.test/users/r/inbox',
  sharedInboxUrl: null,
};

/** The post is live when the first delivery reads it, deleted afterwards. */
function setUp(
  options: {
    allowInsecure?: boolean;
    remote?: Follower;
    /** Who here shared the post, and who follows them elsewhere. */
    sharers?: Record<string, Follower>;
  } = {},
) {
  const sharers = options.sharers ?? {};
  let release!: () => void;
  const authorLookup = new Promise<void>((resolve) => (release = resolve));
  const sent: { type: string; orderingKey?: string }[] = [];
  const recipients: unknown[] = [];
  const ctx = {
    sendActivity: vi.fn(
      async (
        _sender: unknown,
        to: unknown,
        activity: { type: string },
        options: { orderingKey?: string },
      ) => {
        recipients.push(to);
        sent.push({ type: activity.type, orderingKey: options.orderingKey });
      },
    ),
  };
  const posts = {
    find: vi.fn().mockResolvedValueOnce(live).mockResolvedValue(deleted),
    notes: vi.fn(async () => [{}]),
    // The authors of these posts show their profile to everyone.
    hiddenAmong: vi.fn(async () => new Set<string>()),
    create: vi.fn(() => ({ type: 'Create' }) as unknown as Activity),
    update: vi.fn(() => ({ type: 'Update' }) as unknown as Activity),
    delete: vi.fn(() => ({ type: 'Delete' }) as unknown as Activity),
    announce: vi.fn(() => ({ type: 'Announce' }) as unknown as Activity),
  };
  const actors = {
    // The first lookup (the Create's) is slow; the Delete's is not.
    findById: vi
      .fn()
      .mockImplementationOnce(async () => {
        await authorLookup;
        return author;
      })
      .mockResolvedValue(author),
  };
  const follows = {
    remoteFollowers: vi.fn(async ([id]: string[]) => [
      sharers[id] ?? options.remote ?? follower,
    ]),
    remoteFriends: vi.fn(async () => []),
    // A group with no members on other servers.
    remoteMembers: vi.fn(async () => []),
  };
  const federation = {
    context: () => ctx,
    allowInsecure: options.allowInsecure ?? true,
  } as unknown as FederationService;
  const delivery = new FederationDelivery(
    federation,
    new FederationHandOffs(federation, noBlocks),
    posts as unknown as FederatedPosts,
    actors as unknown as FederatedActors,
    follows as unknown as FollowsService,
    // These posts are no comments: read for whose they are, and who shared them.
    {
      findOneBy: () => Promise.resolve(live),
      find: () =>
        Promise.resolve(
          Object.keys(sharers).map((authorActorId) => ({ authorActorId })),
        ),
    } as unknown as Repository<Post>,
    // A person here, on a person's wall.
    {
      findOneBy: () => Promise.resolve({ id: 'a1', domain: null }),
      existsBy: () => Promise.resolve(false),
    } as unknown as Repository<Actor>,
  );
  return { delivery, sent, recipients, release, posts, actors };
}

/** One try of the hand-off of the message of `postId`'s change. */
const attempt = (postId: string) =>
  ({
    message: { id: `m-${postId}`, key: `post:${postId}` },
    signal: new AbortController().signal,
  }) as unknown as OutboxHandlerContext;

/** Blocks no server. */
const noBlocks = {
  isBlocked: () => Promise.resolve(false),
} as unknown as FederationBlocks;
describe('FederationDelivery', () => {
  afterEach(() => vi.restoreAllMocks());

  it('withdraws a hidden post on takedown without sending its current text', async () => {
    const { delivery, posts, release, sent } = setUp();
    posts.find
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(live);
    release();
    await delivery.edited(
      { postId: live.id, stickerRemoved: true },
      attempt(live.id),
    );
    expect(sent).toEqual([{ type: 'Delete', orderingKey: live.uri }]);
  });

  it("orders a post's activities in Fedify's queue by the post", async () => {
    const { delivery, sent, release } = setUp();
    release();
    await delivery.created({ postId: live.id }, attempt(live.id));
    await delivery.deleted({ postId: live.id }, attempt(live.id));
    expect(sent).toEqual([
      { type: 'Create', orderingKey: live.uri },
      { type: 'Delete', orderingKey: live.uri },
    ]);
  });

  it('withdraws a post whose sticker is taken down from who has it in a share, once its author hid their profile', async () => {
    const elsewhere = {
      uri: 'https://shares.test/users/s',
      inboxUrl: 'https://shares.test/users/s/inbox',
      sharedInboxUrl: null,
    };
    const { delivery, posts, actors, recipients, sent } = setUp({
      sharers: { s1: elsewhere },
    });
    posts.find.mockReset().mockResolvedValue(live);
    actors.findById.mockReset().mockResolvedValue({ ...author, hidden: true });
    await delivery.edited(
      { postId: live.id, stickerRemoved: true },
      attempt(live.id),
    );
    const deletion = sent.findIndex(({ type }) => type === 'Delete');
    expect(JSON.stringify(recipients[deletion])).toContain(elsewhere.inboxUrl);
    // The edit is for its author's friends alone.
    const update = sent.findIndex(({ type }) => type === 'Update');
    expect(JSON.stringify(recipients[update] ?? null)).not.toContain(
      elsewhere.inboxUrl,
    );
  });

  describe('a comment', () => {
    const comment = {
      ...row,
      id: 'c1',
      uri: 'https://pletyvo.test/posts/c1',
      deletedAt: null,
      replyToPostId: live.id,
    } as Post;

    it("is queued with its post's key", async () => {
      const { delivery, sent, release } = setUp();
      const comments = delivery as unknown as { posts: { find: Mock } };
      comments.posts.find.mockReset();
      comments.posts.find.mockResolvedValue(comment);
      const rows = delivery as unknown as {
        postRows: { findOneBy: Mock };
        actorRows: { findOneBy: Mock };
      };
      rows.postRows.findOneBy = vi.fn(async () => live);
      rows.actorRows.findOneBy = vi.fn(async () => ({
        id: 'a1',
        domain: null,
      }));
      release();
      await delivery.commented({ postId: comment.id }, attempt(comment.id));
      expect(sent).toEqual([{ type: 'Create', orderingKey: live.uri }]);
    });
  });

  describe('a comment whose readers are unknown', () => {
    const comment = {
      ...row,
      id: 'c1',
      uri: 'https://pletyvo.test/posts/c1',
      deletedAt: null,
      replyToPostId: live.id,
    } as Post;
    const under = (error: Error) => {
      const { delivery, sent, release } = setUp();
      const inner = delivery as unknown as {
        posts: { find: Mock; notes: Mock };
        postRows: { findOneBy: Mock };
        actorRows: { findOneBy: Mock };
      };
      inner.posts.find.mockReset();
      inner.posts.find.mockResolvedValue(comment);
      inner.posts.notes.mockRejectedValue(error);
      inner.postRows.findOneBy = vi.fn(async () => live);
      inner.actorRows.findOneBy = vi.fn(async () => ({
        id: 'a1',
        domain: null,
      }));
      release();
      return { delivery, sent };
    };

    it('sends nothing, and is done, when they never will be', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { delivery, sent } = under(new ReadersGoneError());
      await delivery.commented({ postId: 'c1' }, attempt('c1'));
      expect(sent).toEqual([]);
    });

    it('throws for the outbox to try again, when they may be', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { delivery } = under(new ReadersUnknownError());
      await expect(
        delivery.commented({ postId: 'c1' }, attempt('c1')),
      ).rejects.toThrow('failed');
    });
  });

  it('throws a hand-off that failed, for the outbox to try again', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { delivery, release } = setUp();
    const ctx = (
      delivery as unknown as {
        federation: { context: () => { sendActivity: Mock } };
      }
    ).federation.context();
    ctx.sendActivity.mockRejectedValueOnce(new Error('Redis is down'));
    release();
    await expect(
      delivery.created({ postId: live.id }, attempt(live.id)),
    ).rejects.toThrow(`Delivering post ${live.id} failed: Error`);
  });

  describe('with plain http not allowed', () => {
    // The skip is logged as a warning, which these tests need not show.
    beforeEach(() => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });

    const plain = {
      uri: 'http://remote.test/users/r',
      inboxUrl: 'http://remote.test/users/r/inbox',
      sharedInboxUrl: 'http://remote.test/inbox',
    };

    it('skips a stored http inbox', async () => {
      const { delivery, sent, release } = setUp({
        allowInsecure: false,
        remote: plain,
      });
      release();
      await delivery.created({ postId: live.id }, attempt(live.id));
      expect(sent).toEqual([]);
    });

    it('sends to an https inbox, without its http shared inbox', async () => {
      const { delivery, sent, recipients, release } = setUp({
        allowInsecure: false,
        remote: { ...follower, sharedInboxUrl: plain.sharedInboxUrl },
      });
      release();
      await delivery.created({ postId: live.id }, attempt(live.id));
      expect(sent).toHaveLength(1);
      expect(recipients[0]).toEqual([
        {
          id: new URL(follower.uri),
          inboxId: new URL(follower.inboxUrl),
          endpoints: { sharedInbox: null },
        },
      ]);
    });
  });
});
