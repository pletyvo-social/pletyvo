import type { InboxContext } from '@fedify/fedify';
import { Group, Note, Person, Update } from '@fedify/vocab';
import type { ActorsService } from '../actors/actors.service.js';
import type { InstanceUrls } from '../instance/instance-urls.js';
import type { FederationSettings } from './federation.service.js';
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
  let updates: RemoteActorUpdates;

  beforeEach(() => {
    actors = {
      findRemote: vi.fn().mockResolvedValue({ type: 'person' }),
      upsertRemote: vi.fn().mockResolvedValue({}),
    };
    inbox = { ignore: vi.fn() };
    updates = new RemoteActorUpdates(
      actors as unknown as ActorsService,
      inbox as unknown as InboxHandlers,
      { domain: 'pletyvo.example' } as InstanceUrls,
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
  });
});
