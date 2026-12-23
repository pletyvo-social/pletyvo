import type { InboxContext } from '@fedify/fedify';
import { Group, Note, Person, Update } from '@fedify/vocab';
import type { ActorsService } from '../actors/actors.service.js';
import type { InstanceUrls } from '../instance/instance-urls.js';
import type {
  FederationService,
  FederationSettings,
} from './federation.service.js';
import type { InboxHandlers } from './inbox.handlers.js';
import { RemoteActorUpdates } from './remote-actor-updates.js';

const noFetch = () => Promise.reject(new Error('no network in unit tests'));
const ctx = { documentLoader: noFetch } as unknown as InboxContext<void>;
const ID = 'https://social.example/users/olena';

const person = (id = ID, values: Record<string, unknown> = {}) =>
  new Person({
    id: new URL(id),
    preferredUsername: 'olena',
    name: 'Олена',
    inbox: new URL(`${id}/inbox`),
    ...values,
  });
const update = (object: Person | Group | Note, actor = ID) =>
  new Update({ id: new URL(`${ID}#u1`), actor: new URL(actor), object });

describe('RemoteActorUpdates', () => {
  let actors: {
    findRemote: ReturnType<typeof vi.fn>;
    upsertRemote: ReturnType<typeof vi.fn>;
  };
  let inbox: { ignore: ReturnType<typeof vi.fn> };
  let federation: { forgetDocument: ReturnType<typeof vi.fn> };
  let updates: RemoteActorUpdates;

  beforeEach(() => {
    actors = {
      findRemote: vi.fn().mockResolvedValue({ type: 'person' }),
      upsertRemote: vi.fn().mockResolvedValue({}),
    };
    inbox = { ignore: vi.fn() };
    federation = { forgetDocument: vi.fn().mockResolvedValue(undefined) };
    updates = new RemoteActorUpdates(
      actors as unknown as ActorsService,
      inbox as unknown as InboxHandlers,
      { domain: 'pletyvo.example' } as InstanceUrls,
      federation as unknown as FederationService,
      { allowInsecure: false } as FederationSettings,
    );
  });

  it('stores what the sender’s own Person says', async () => {
    const done = await updates.updated(
      ctx,
      update(person(ID, { summary: '<p>Bio</p>' })),
    );
    expect(done).toBe(true);
    expect(actors.upsertRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: ID,
        displayName: 'Олена',
        summary: 'Bio',
      }),
    );
  });

  it('forgets the cached document of the actor before it is stored', async () => {
    await updates.updated(ctx, update(person()));
    expect(federation.forgetDocument).toHaveBeenCalledWith(new URL(ID));
    expect(federation.forgetDocument.mock.invocationCallOrder[0]).toBeLessThan(
      actors.upsertRemote.mock.invocationCallOrder[0],
    );
  });

  it('forgets it before reading an Update that names the actor by id', async () => {
    const loaded: { url: string; forgotten: boolean }[] = [];
    const reading = {
      documentLoader: (url: string) => {
        loaded.push({
          url,
          forgotten: federation.forgetDocument.mock.calls.length > 0,
        });
        return Promise.reject(new Error('no network in unit tests'));
      },
    } as unknown as InboxContext<void>;
    const byId = new Update({
      id: new URL(`${ID}#u2`),
      actor: new URL(ID),
      object: new URL(ID),
    });
    await expect(updates.updated(reading, byId)).rejects.toThrow();
    expect(federation.forgetDocument).toHaveBeenCalledWith(new URL(ID));
    expect(loaded).toEqual([{ url: ID, forgotten: true }]);
  });

  it('clears the bio an Update leaves out', async () => {
    await updates.updated(ctx, update(person()));
    expect(actors.upsertRemote).toHaveBeenCalledWith(
      expect.objectContaining({ summary: null, iconUrl: null, imageUrl: null }),
    );
  });

  it('drops an Update of another actor', async () => {
    const other = 'https://social.example/users/other';
    expect(await updates.updated(ctx, update(person(other)))).toBe(true);
    expect(actors.upsertRemote).not.toHaveBeenCalled();
    expect(federation.forgetDocument).not.toHaveBeenCalled();
    expect(inbox.ignore).toHaveBeenCalledWith(
      expect.anything(),
      'it updates another actor',
    );
  });

  it('refreshes a stored remote group', async () => {
    const id = 'https://lemmy.example/c/makers';
    actors.findRemote.mockResolvedValue({ type: 'group' });
    const group = new Group({
      id: new URL(id),
      preferredUsername: 'makers',
      name: 'Makers',
      inbox: new URL(`${id}/inbox`),
    });
    expect(await updates.updated(ctx, update(group, id))).toBe(true);
    expect(actors.upsertRemote).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'group', displayName: 'Makers' }),
    );
  });

  it('does not store an actor it has not met', async () => {
    actors.findRemote.mockResolvedValue(null);
    expect(await updates.updated(ctx, update(person()))).toBe(true);
    expect(actors.upsertRemote).not.toHaveBeenCalled();
  });

  it('leaves a Note to RemotePosts', async () => {
    const note = new Note({
      id: new URL(`${ID}/notes/1`),
      attribution: new URL(ID),
      content: 'hi',
    });
    expect(await updates.updated(ctx, update(note))).toBe(false);
    expect(actors.upsertRemote).not.toHaveBeenCalled();
    expect(inbox.ignore).not.toHaveBeenCalled();
    expect(federation.forgetDocument).not.toHaveBeenCalled();
  });
});
