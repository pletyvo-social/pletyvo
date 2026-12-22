import type { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import { Logger } from '@nestjs/common';
import type { OutboxHandlerContext } from '@nestjs/outbox';
import type { Activity } from '@fedify/vocab';
import { FetchError } from '@fedify/fedify';
import type { ActorsService } from '../actors/actors.service.js';
import type {
  FederatedActor,
  FindOptions,
} from './federated-actors.service.js';
import type { FollowActivity } from './federation-outbox.js';
import type { FederationService } from './federation.service.js';
import { FollowActivities } from './friend-activities.js';
import { FederationHandOffs } from './hand-offs.js';

const base = new URL('https://pletyvo.test');
const remote = {
  id: 'r1',
  uri: 'https://remote.test/users/r',
  inboxUrl: 'https://remote.test/users/r/inbox',
  sharedInboxUrl: null,
  domain: 'remote.test',
};
const follow = 'https://remote.test/follows/1';
const local = (type: 'person' | 'group', hidden = false) =>
  ({
    identifier: type === 'person' ? 'users/olena' : 'groups/club',
    actor: { id: 'l1', type },
    hidden,
  }) as FederatedActor;

/**
 * FollowActivities on a Fedify context that notes what it is handed. The
 * local actor is `found` as given: a hidden one only `withHidden`.
 */
function setUp(found: FederatedActor = local('person')) {
  const ctx = {
    getActorUri: (identifier: string) => new URL(`/${identifier}`, base),
    sendActivity: vi.fn(
      async (
        _sender: unknown,
        _to: unknown,
        _activity: Activity,
        _options?: object,
      ) => {},
    ),
  };
  const federation = {
    context: () => ctx,
    allowInsecure: true,
  } as unknown as FederationService;
  const activities = new FollowActivities(
    federation,
    new FederationHandOffs(federation, noBlocks),
    {
      findById: async (_id: string, { withHidden }: FindOptions = {}) =>
        found.hidden && !withHidden ? null : found,
    } as never,
    { findById: async () => remote } as unknown as ActorsService,
  );
  const sent = () =>
    ctx.sendActivity.mock.calls.map(([, , activity, options]) => ({
      type: activity.constructor.name,
      id: activity.id?.href,
      options,
    }));
  return { activities, ctx, sent };
}

const message = (id: string) =>
  ({
    message: { id, key: `pair:l1 ${remote.id}` },
    signal: new AbortController().signal,
  }) as unknown as OutboxHandlerContext;
const of = (type: FollowActivity['type']): FollowActivity => ({
  type,
  localActorId: 'l1',
  remoteActorId: remote.id,
  followUri: follow,
});

/** Blocks no server. */
const noBlocks = {
  isBlockedUrl: () => Promise.resolve(false),
} as unknown as FederationBlocks;
describe('FollowActivities', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends an Accept with the id of its message, the same each time it is tried, in the pair’s order', async () => {
    const { activities, sent } = setUp();
    await activities.activity(of('Accept'), message('m1'));
    await activities.activity(of('Accept'), message('m1'));
    const accept = {
      type: 'Accept',
      id: 'https://pletyvo.test/users/olena#accepts/m1',
      options: {
        preferSharedInbox: true,
        orderingKey: `friend:https://pletyvo.test/users/olena ${remote.uri}`,
      },
    };
    expect(sent()).toEqual([accept, accept]);
  });

  it('sends a Reject or an Undo from a person who hid their profile since, but no Accept', async () => {
    const { activities, sent } = setUp(local('person', true));
    await activities.activity(of('Accept'), message('m1'));
    await activities.activity(of('Reject'), message('m2'));
    await activities.activity(of('Undo'), message('m3'));
    expect(sent().map(({ type, id }) => ({ type, id }))).toEqual([
      { type: 'Reject', id: 'https://pletyvo.test/users/olena#rejects/m2' },
      { type: 'Undo', id: 'https://pletyvo.test/users/olena#undos/m3' },
    ]);
  });

  it('sends a group’s Accept as any activity, with no ordering key', async () => {
    const { activities, sent } = setUp(local('group'));
    await activities.activity(of('Accept'), message('m1'));
    expect(sent()).toEqual([
      {
        type: 'Accept',
        id: 'https://pletyvo.test/groups/club#accepts/m1',
        options: undefined,
      },
    ]);
  });

  it('throws a hand-off that failed, for the outbox to try again, naming nobody', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { activities, ctx } = setUp();
    ctx.sendActivity.mockRejectedValueOnce(
      new FetchError(remote.inboxUrl, `HTTP 503: ${remote.inboxUrl}`),
    );
    const failed = activities.turnedDown(
      {
        localActorId: 'l1',
        follower: {
          uri: remote.uri,
          inboxUrl: remote.inboxUrl,
          sharedInboxUrl: null,
        },
        followUri: follow,
      },
      message('m1'),
    );
    await expect(failed).rejects.toThrow(
      'Sending a Reject activity failed: FetchError',
    );
    await failed.catch((error: Error) =>
      expect(error.message).not.toContain('remote.test'),
    );
    expect(logged.mock.calls.flat().join('\n')).not.toContain('remote.test');
  });
});
