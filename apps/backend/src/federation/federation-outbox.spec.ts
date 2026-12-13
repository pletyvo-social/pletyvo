import { Logger } from '@nestjs/common';
import { FetchError } from '@fedify/fedify';
import {
  friendChange,
  friendRemoved,
  handOff,
  HandOffError,
  likeChange,
  postChange,
} from './federation-outbox.js';

describe('outbox messages', () => {
  it('key a friendship change by the pair, whichever of the two acted', () => {
    const request = friendChange('friend.requested', {
      requestId: 'f1',
      fromActorId: 'a',
      toActorId: 'b',
      followUri: 'https://pletyvo.test/users/a#follows/f1',
    });
    const ended = friendRemoved({
      actorId: 'b',
      otherActorId: 'a',
      outgoingUri: null,
      incomingUri: null,
    });
    expect(request).toMatchObject({
      topic: 'friend.requested',
      key: 'pair:a b',
    });
    expect(ended).toMatchObject({ topic: 'friend.removed', key: 'pair:a b' });
    // Each its own id, which what it sends is named after.
    expect(request.id).not.toBe(ended.id);
  });

  it('key a comment’s changes by its post, with the post’s own', () => {
    expect(
      postChange({ id: 'p1', replyToPostId: null }, 'created'),
    ).toMatchObject({
      topic: 'post.created',
      key: 'post:p1',
      payload: { postId: 'p1' },
    });
    expect(
      postChange({ id: 'c1', replyToPostId: 'p1' }, 'deleted'),
    ).toMatchObject({
      topic: 'comment.deleted',
      key: 'post:p1',
      payload: { postId: 'c1' },
    });
  });

  it('key a like by the person and what they like', () => {
    expect(
      likeChange('unliked', { postId: 'p1', actorId: 'a', uri: 'u' }),
    ).toMatchObject({ topic: 'post.unliked', key: 'like:a p1' });
  });
});

describe('handOff', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs and throws a failure by its kind alone, never what it names', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const url = 'https://remote.example/inbox';
    const failed = handOff(new Logger('Federation'), 'Sending it failed', () =>
      Promise.reject(
        new FetchError(
          url,
          `HTTP 503: ${url}`,
          new Response(null, { status: 503 }),
        ),
      ),
    );
    await expect(failed).rejects.toEqual(
      new HandOffError('Sending it failed: FetchError, HTTP 503'),
    );
    expect(logged).toHaveBeenCalledOnce();
    expect(logged.mock.calls.flat().join('\n')).not.toContain('remote.example');
  });
});
