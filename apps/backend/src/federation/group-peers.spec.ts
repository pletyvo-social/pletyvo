import type { Clock } from '../common/clock.js';
import type {
  FederationService,
  FederationSettings,
} from './federation.service.js';
import { GroupPeers } from './group-peers.js';

const pletyvo = (metadata: unknown) => ({
  software: { name: 'pletyvo', version: '1.0.0' },
  protocols: ['activitypub'],
  metadata,
});

describe('GroupPeers.supports', () => {
  let now = 0;
  const clock = { now: () => now } as Clock;
  const settings = { httpLookup: false } as FederationSettings;
  const lookupNodeInfo = vi.fn();
  const federation = {
    context: () => ({ lookupNodeInfo }),
  } as unknown as FederationService;
  const peers = () => new GroupPeers(federation, settings, clock);

  beforeEach(() => {
    now = 0;
    lookupNodeInfo.mockReset();
  });

  it('says yes for a Pletyvo server that takes group members', async () => {
    lookupNodeInfo.mockResolvedValue(pletyvo({ pletyvo: { groupMembers: 1 } }));
    expect(await peers().supports('b.example')).toBe(true);
    expect(lookupNodeInfo.mock.calls[0][0]).toBe('https://b.example/');
  });

  it('takes a later version of the flag', async () => {
    lookupNodeInfo.mockResolvedValue(pletyvo({ pletyvo: { groupMembers: 2 } }));
    expect(await peers().supports('b.example')).toBe(true);
  });

  it.each([
    [
      'Mastodon',
      {
        software: { name: 'mastodon', version: '4.3.0' },
        metadata: { pletyvo: { groupMembers: 1 } },
      },
    ],
    ['an older Pletyvo', pletyvo({ nodeName: 'Old' })],
    [
      'a Pletyvo with a flag it can’t read',
      pletyvo({ pletyvo: { groupMembers: 'yes' } }),
    ],
    ['a server without NodeInfo', undefined],
  ])('says no for %s', async (_name, info) => {
    lookupNodeInfo.mockResolvedValue(info);
    expect(await peers().supports('b.example')).toBe(false);
  });

  it('says no when the lookup fails', async () => {
    lookupNodeInfo.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await peers().supports('b.example')).toBe(false);
  });

  it('asks again over http only when development allows it', async () => {
    lookupNodeInfo
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValueOnce(pletyvo({ pletyvo: { groupMembers: 1 } }));
    const dev = new GroupPeers(
      federation,
      { httpLookup: true } as FederationSettings,
      clock,
    );
    expect(await dev.supports('b.localhost:3001')).toBe(true);
    expect(lookupNodeInfo.mock.calls.map(([url]) => url)).toEqual([
      'https://b.localhost:3001/',
      'http://b.localhost:3001/',
    ]);
  });

  it('remembers a yes for an hour, a no for five minutes', async () => {
    const asked = peers();
    lookupNodeInfo.mockResolvedValue(pletyvo({ pletyvo: { groupMembers: 1 } }));
    await asked.supports('b.example');
    now += 59 * 60_000;
    await asked.supports('B.EXAMPLE');
    expect(lookupNodeInfo).toHaveBeenCalledTimes(1);
    now += 2 * 60_000;
    await asked.supports('b.example');
    expect(lookupNodeInfo).toHaveBeenCalledTimes(2);

    lookupNodeInfo.mockResolvedValue(undefined);
    await asked.supports('c.example');
    now += 4 * 60_000;
    expect(await asked.supports('c.example')).toBe(false);
    expect(lookupNodeInfo).toHaveBeenCalledTimes(3);
    now += 2 * 60_000;
    await asked.supports('c.example');
    expect(lookupNodeInfo).toHaveBeenCalledTimes(4);
  });

  it('asks once for many questions at the same time', async () => {
    let answer!: (value: unknown) => void;
    lookupNodeInfo.mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    const asked = peers();
    const both = Promise.all([
      asked.supports('b.example'),
      asked.supports('b.example'),
    ]);
    answer(pletyvo({ pletyvo: { groupMembers: 1 } }));
    expect(await both).toEqual([true, true]);
    expect(lookupNodeInfo).toHaveBeenCalledTimes(1);
  });
});
