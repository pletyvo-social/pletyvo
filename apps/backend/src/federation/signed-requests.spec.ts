import type { Request } from 'express';
import type { ActorsService } from '../actors/actors.service.js';
import type { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import type { InstanceUrls } from '../instance/instance-urls.js';
import type { FederationService } from './federation.service.js';
import { toRemoteActor } from './remote-actor.js';
import { SignedRequests } from './signed-requests.js';

vi.mock('./remote-actor.js', () => ({ toRemoteActor: vi.fn() }));

describe('SignedRequests', () => {
  const federation = {
    requestContext: () => ({
      getSignedKeyOwner: () => Promise.resolve({}),
      documentLoader: vi.fn(),
    }),
  } as unknown as FederationService;
  const blocks = {
    isBlocked: (host: string) =>
      Promise.resolve(host.startsWith('blocked.example')),
  } as FederationBlocks;
  const signerOn = (domain: string) => {
    vi.mocked(toRemoteActor).mockResolvedValue({
      domain,
    } as Awaited<ReturnType<typeof toRemoteActor>>);
    const actors = { upsertRemote: vi.fn().mockResolvedValue({ domain }) };
    const signed = new SignedRequests(
      federation,
      actors as unknown as ActorsService,
      { domain: 'here.example' } as InstanceUrls,
      { allowPrivateAddress: false, httpLookup: false, allowInsecure: false },
      blocks,
    );
    return { signed, actors };
  };

  it('knows nobody for a signer on a blocked server', async () => {
    const { signed, actors } = signerOn('blocked.example:8443');
    expect(await signed.signer({} as Request)).toBeNull();
    expect(actors.upsertRemote).not.toHaveBeenCalled();
  });

  it('knows a signer on any other server', async () => {
    const { signed, actors } = signerOn('allowed.example');
    expect(await signed.signer({} as Request)).toEqual({
      domain: 'allowed.example',
    });
    expect(actors.upsertRemote).toHaveBeenCalled();
  });
});
