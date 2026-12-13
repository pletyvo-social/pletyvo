import { Logger } from '@nestjs/common';
import type { Mock } from 'vitest';
import type { Activity } from '@fedify/vocab';
import type { Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import type { FollowsService } from '../follows/follows.service.js';
import type { Post } from '../posts/post.entity.js';
import type { FederatedActors } from './federated-actors.service.js';
import type { FederatedPosts } from './federated-posts.service.js';
import { FederationDelivery } from './federation.delivery.js';
import type { FederationService } from './federation.service.js';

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
function setUp(options: { allowInsecure?: boolean; remote?: Follower } = {}) {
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
    remoteFollowers: vi.fn(async () => [options.remote ?? follower]),
  };
  const delivery = new FederationDelivery(
    {
      context: () => ctx,
      allowInsecure: options.allowInsecure ?? true,
    } as unknown as FederationService,
    posts as unknown as FederatedPosts,
    actors as unknown as FederatedActors,
    follows as unknown as FollowsService,
    // Read for comments only, which these posts aren't.
    {} as Repository<Post>,
    {} as Repository<Actor>,
  );
  return { delivery, sent, recipients, release };
}

describe('FederationDelivery', () => {
  it("never sends a post's Create after its Delete", async () => {
    const { delivery, sent, release } = setUp();
    const created = delivery.created({ postId: live.id });
    const removed = delivery.deleted({ postId: live.id });
    // Let the Delete run as far as it can before the Create's lookup ends.
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([created, removed]);
    expect(sent.map((s) => s.type)).toEqual(['Create', 'Delete']);
  });

  it("orders a post's activities in Fedify's queue by the post", async () => {
    const { delivery, sent, release } = setUp();
    release();
    await delivery.created({ postId: live.id });
    await delivery.deleted({ postId: live.id });
    expect(sent).toEqual([
      { type: 'Create', orderingKey: live.uri },
      { type: 'Delete', orderingKey: live.uri },
    ]);
  });

  describe('a comment', () => {
    const comment = {
      ...row,
      id: 'c1',
      uri: 'https://pletyvo.test/posts/c1',
      deletedAt: null,
      replyToPostId: live.id,
    } as Post;

    it("waits for its post's delivery and is queued with its post's key", async () => {
      const { delivery, sent, release } = setUp();
      const comments = delivery as unknown as { posts: { find: Mock } };
      // The post is read first (its Create), then the comment.
      comments.posts.find.mockReset();
      comments.posts.find
        .mockResolvedValueOnce(live)
        .mockResolvedValue(comment);
      const rows = delivery as unknown as {
        postRows: { findOneBy: Mock };
        actorRows: { findOneBy: Mock };
      };
      rows.postRows.findOneBy = vi.fn(async () => live);
      rows.actorRows.findOneBy = vi.fn(async () => ({
        id: 'a1',
        domain: null,
      }));
      const created = delivery.created({ postId: live.id });
      const commented = delivery.commented({ postId: comment.id });
      // The comment runs as far as it can while the post's Create waits.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(sent).toEqual([]);
      release();
      await Promise.all([created, commented]);
      expect(sent).toEqual([
        { type: 'Create', orderingKey: live.uri },
        { type: 'Create', orderingKey: live.uri },
      ]);
    });
  });

  describe('with plain http not allowed', () => {
    // The skip is logged as a warning, which these tests need not show.
    beforeEach(() => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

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
      await delivery.created({ postId: live.id });
      expect(sent).toEqual([]);
    });

    it('sends to an https inbox, without its http shared inbox', async () => {
      const { delivery, sent, recipients, release } = setUp({
        allowInsecure: false,
        remote: { ...follower, sharedInboxUrl: plain.sharedInboxUrl },
      });
      release();
      await delivery.created({ postId: live.id });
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
