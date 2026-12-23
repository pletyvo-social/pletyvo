import { Logger } from '@nestjs/common';
import { FetchError } from '@fedify/fedify';
import { Person } from '@fedify/vocab';
import type { Job } from 'bullmq';
import { IsNull, Not, type Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import type { ActorsService } from '../actors/actors.service.js';
import type { ConsumerFailures } from '../common/background-jobs.js';
import type { FederationBlocks } from '../federation-blocks/federation-blocks.service.js';
import type { RemoteGroup } from '../groups/remote-group.entity.js';
import type { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import type {
  FederationService,
  FederationSettings,
} from './federation.service.js';
import { Budget, LATER } from './relay-budget.js';
import type {
  RemoteActorJobName,
  RemotePicturesJobData,
} from './remote-actor-pictures.jobs.js';
import { RemoteActorPicturesProcessor } from './remote-actor-pictures.processor.js';
import type { RemotePictures } from './remote-pictures.js';
import type { RemoteWallPosts } from './remote-wall-posts.js';
import type { UnusablePictures } from './unusable-pictures.js';

const ICON = 'https://elsewhere.example/media/icon.webp';
const OLD_ICON = 'https://elsewhere.example/media/old-icon.webp';
const IMAGE = 'https://elsewhere.example/media/cover.webp';
const OLD_IMAGE = 'https://elsewhere.example/media/old-cover.webp';

/** A remote actor as stored here, with `fields` over a person's. */
const remote = (fields: Partial<Actor> = {}): Actor =>
  ({
    id: 'actor-1',
    type: 'person',
    username: 'olha',
    domain: 'elsewhere.example',
    uri: 'https://elsewhere.example/users/olha',
    inboxUrl: 'https://elsewhere.example/users/olha/inbox',
    sharedInboxUrl: null,
    displayName: 'Ольга',
    summary: null,
    iconUrl: ICON,
    imageUrl: null,
    documentReadAt: new Date(),
    verified: false,
    publicKeyPem: null,
    ...fields,
  }) as Actor;

const job = (name: RemoteActorJobName, actorId = 'actor-1') =>
  ({ name, data: { actorId }, id: `${name}_${actorId}` }) as Job<
    RemotePicturesJobData,
    void,
    RemoteActorJobName
  >;

describe('RemoteActorPicturesProcessor', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const make = ({
    actor = remote(),
    appearance = null as Partial<ProfileAppearance> | null,
    card = null as Partial<RemoteGroup> | null,
    copied = ['media-new'] as (string | null | typeof LATER)[],
    blocked = false,
    document = null as unknown,
    unusable = false,
  } = {}) => {
    const actors = {
      findOneBy: vi.fn().mockResolvedValue(actor),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const appearances = {
      findOneBy: vi.fn().mockResolvedValue(appearance),
      upsert: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const cards = {
      findOneBy: vi.fn().mockResolvedValue(card),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
    };
    const copy = vi.fn();
    for (const result of copied) copy.mockResolvedValueOnce(result);
    const pictures = { copy };
    const tried = {
      has: vi.fn().mockResolvedValue(unusable),
      remember: vi.fn().mockResolvedValue(undefined),
    };
    const stored = { upsertRemote: vi.fn().mockResolvedValue(actor) };
    const lookupObject = vi.fn().mockResolvedValue(document);
    const documentLoader = vi.fn().mockRejectedValue(new Error('not here'));
    const federation = {
      context: () => ({ lookupObject, documentLoader }),
    };
    const blocks = { isBlockedUrl: vi.fn().mockResolvedValue(blocked) };
    const copyPictures = vi.fn().mockResolvedValue(false);
    const processor = new RemoteActorPicturesProcessor(
      actors as unknown as Repository<Actor>,
      appearances as unknown as Repository<ProfileAppearance>,
      cards as unknown as Repository<RemoteGroup>,
      pictures as unknown as RemotePictures,
      tried as unknown as UnusablePictures,
      stored as unknown as ActorsService,
      federation as unknown as FederationService,
      {
        allowInsecure: false,
        allowPrivateAddress: false,
        httpLookup: false,
      } satisfies FederationSettings,
      blocks as unknown as FederationBlocks,
      { enabled: true },
      { stopped: vi.fn() } as unknown as ConsumerFailures,
      { copyPictures } as unknown as RemoteWallPosts,
    );
    return {
      processor,
      copyPictures,
      actors,
      appearances,
      cards,
      copy,
      tried,
      upsertRemote: stored.upsertRemote,
      lookupObject,
      documentLoader,
    };
  };

  /** Whether anything was written of the actor's copies. */
  const wrote = ({ appearances, cards }: ReturnType<typeof make>) =>
    [appearances.upsert, appearances.update, cards.update].some(
      (write) => write.mock.calls.length > 0,
    );

  it('copies the pictures of a post, tried again while one may still come', async () => {
    const made = make();
    const data = {
      postId: 'post-1',
      revision: null,
      pictures: [],
      words: null,
    };
    const post = { name: 'post', data } as unknown as Parameters<
      typeof made.processor.process
    >[0];
    await made.processor.process(post);
    expect(made.copyPictures).toHaveBeenCalledExactlyOnceWith(data);

    made.copyPictures.mockResolvedValue(true);
    await expect(made.processor.process(post)).rejects.toThrow(
      'may still come',
    );
  });

  describe('pictures', () => {
    it('copies a new avatar and notes its source', async () => {
      const made = make({
        appearance: { actorId: 'actor-1', avatarSource: OLD_ICON },
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'actor-1' }),
        { url: ICON, alt: null },
        'avatar',
        expect.any(Budget),
      );
      expect(made.appearances.upsert).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1', avatarMediaId: 'media-new', avatarSource: ICON },
        ['actorId'],
      );
    });

    it('does nothing when the source is the same', async () => {
      const made = make({
        appearance: {
          actorId: 'actor-1',
          avatarMediaId: 'media-old',
          avatarSource: ICON,
        },
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).not.toHaveBeenCalled();
      expect(wrote(made)).toBe(false);
    });

    it('clears the copy when the document has no icon', async () => {
      const made = make({
        actor: remote({ iconUrl: null }),
        appearance: {
          actorId: 'actor-1',
          avatarMediaId: 'media-old',
          avatarSource: OLD_ICON,
        },
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).not.toHaveBeenCalled();
      expect(made.appearances.update).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1' },
        { avatarMediaId: null, avatarSource: null },
      );
    });

    it('never copies a person’s cover, and drops its copy once their document has none', async () => {
      // No image now (hidden there), a cover copied before: the copy goes,
      // as the person's page, found by nobody now, never opens again.
      const gone = make({
        actor: remote({ imageUrl: null }),
        appearance: {
          actorId: 'actor-1',
          avatarSource: ICON,
          coverMediaId: 'cover-old',
          coverSource: OLD_IMAGE,
        },
      });
      await gone.processor.process(job('pictures'));
      expect(gone.copy).not.toHaveBeenCalled();
      expect(gone.appearances.update).toHaveBeenCalledWith(
        { actorId: 'actor-1', coverSource: Not(IsNull()) },
        { coverMediaId: null, coverSource: null },
      );
      expect(gone.appearances.upsert).not.toHaveBeenCalled();

      // Another image now: the person's page copies it, not this.
      const changed = make({
        actor: remote({ imageUrl: IMAGE }),
        appearance: {
          actorId: 'actor-1',
          avatarSource: ICON,
          coverMediaId: 'cover-old',
          coverSource: OLD_IMAGE,
        },
      });
      await changed.processor.process(job('pictures'));
      expect(changed.copy).not.toHaveBeenCalled();
      expect(wrote(changed)).toBe(false);
    });

    it('runs again when a person’s cover goes while it runs, and drops its copy then', async () => {
      // Hidden there while the job ran: stored again without an image, and
      // its job not queued again, as this one was running.
      const made = make({
        actor: remote({ imageUrl: null }),
        appearance: {
          actorId: 'actor-1',
          avatarSource: ICON,
          coverMediaId: 'cover-old',
          coverSource: IMAGE,
        },
      });
      made.actors.findOneBy.mockResolvedValueOnce(remote({ imageUrl: IMAGE }));
      await expect(made.processor.process(job('pictures'))).rejects.toThrow(
        'Pictures of actor-1 changed meanwhile',
      );
      expect(made.appearances.update).not.toHaveBeenCalled();

      // Its next try: the copy goes.
      await made.processor.process(job('pictures'));
      expect(made.appearances.update).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1', coverSource: Not(IsNull()) },
        { coverMediaId: null, coverSource: null },
      );
    });

    it('retries when the picture may still come (LATER)', async () => {
      const made = make({ copied: [LATER] });
      await expect(made.processor.process(job('pictures'))).rejects.toThrow();
      expect(wrote(made)).toBe(false);
      expect(made.tried.remember).not.toHaveBeenCalled();
    });

    it('keeps the old copy when the picture can’t be had (null)', async () => {
      const made = make({
        appearance: {
          actorId: 'actor-1',
          avatarMediaId: 'media-old',
          avatarSource: OLD_ICON,
        },
        copied: [null],
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).toHaveBeenCalledOnce();
      expect(wrote(made)).toBe(false);
      // Not asked for again for a while.
      expect(made.tried.remember).toHaveBeenCalledExactlyOnceWith(
        'actor-1',
        ICON,
      );
    });

    it('doesn’t ask again for a picture that couldn’t be had lately', async () => {
      const made = make({
        appearance: { actorId: 'actor-1', avatarSource: OLD_ICON },
        unusable: true,
      });
      await made.processor.process(job('pictures'));

      expect(made.tried.has).toHaveBeenCalledWith('actor-1', ICON);
      expect(made.copy).not.toHaveBeenCalled();
      expect(wrote(made)).toBe(false);
    });

    it('asks nothing of a blocked server', async () => {
      const made = make({
        appearance: { actorId: 'actor-1', avatarSource: OLD_ICON },
        blocked: true,
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).not.toHaveBeenCalled();
      expect(wrote(made)).toBe(false);
    });

    it('updates a remote group’s card pictures', async () => {
      const made = make({
        actor: remote({ type: 'group', iconUrl: ICON, imageUrl: null }),
        card: {
          actorId: 'actor-1',
          avatarMediaId: 'avatar-old',
          avatarSource: OLD_ICON,
          coverMediaId: 'cover-old',
          coverSource: OLD_IMAGE,
        },
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'actor-1' }),
        { url: ICON, alt: null },
        'avatar',
        expect.any(Budget),
      );
      expect(made.cards.update).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1' },
        {
          avatarMediaId: 'media-new',
          avatarSource: ICON,
          coverMediaId: null,
          coverSource: null,
        },
      );
      expect(made.appearances.upsert).not.toHaveBeenCalled();
    });

    it('copies a remote group’s new cover', async () => {
      const made = make({
        actor: remote({ type: 'group', iconUrl: ICON, imageUrl: IMAGE }),
        card: {
          actorId: 'actor-1',
          avatarMediaId: 'avatar-old',
          avatarSource: ICON,
          coverMediaId: 'cover-old',
          coverSource: OLD_IMAGE,
        },
        copied: ['cover-new'],
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: 'actor-1' }),
        { url: IMAGE, alt: null },
        'cover',
        expect.any(Budget),
      );
      expect(made.cards.update).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1' },
        { coverMediaId: 'cover-new', coverSource: IMAGE },
      );
    });

    it('keeps what came of a group’s pictures, and retries the one that may still come', async () => {
      const made = make({
        actor: remote({ type: 'group', iconUrl: ICON, imageUrl: IMAGE }),
        card: { actorId: 'actor-1', avatarSource: null, coverSource: null },
        copied: ['avatar-new', LATER],
      });
      await expect(made.processor.process(job('pictures'))).rejects.toThrow();

      expect(made.cards.update).toHaveBeenCalledExactlyOnceWith(
        { actorId: 'actor-1' },
        { avatarMediaId: 'avatar-new', avatarSource: ICON },
      );
    });

    it('does nothing for a group nobody here is in', async () => {
      const made = make({
        actor: remote({ type: 'group' }),
        card: null,
      });
      await made.processor.process(job('pictures'));

      expect(made.copy).not.toHaveBeenCalled();
      expect(wrote(made)).toBe(false);
    });

    it('does nothing for an actor of this server, or one gone', async () => {
      const local = make({ actor: remote({ domain: null }) });
      await local.processor.process(job('pictures'));
      expect(local.copy).not.toHaveBeenCalled();
      expect(wrote(local)).toBe(false);

      const gone = make({ actor: null as unknown as Actor });
      await gone.processor.process(job('pictures'));
      expect(gone.copy).not.toHaveBeenCalled();
    });
  });

  describe('document', () => {
    const person = (id: string, name: string) =>
      new Person({
        id: new URL(id),
        inbox: new URL(`${id}/inbox`),
        preferredUsername: 'olha',
        name,
      });

    it('reads the actor’s document again and stores what it says', async () => {
      const made = make({
        document: person('https://elsewhere.example/users/olha', 'Ольга Н.'),
      });
      await made.processor.process(job('document'));

      expect(made.lookupObject).toHaveBeenCalledWith(
        'https://elsewhere.example/users/olha',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(made.upsertRemote).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          uri: 'https://elsewhere.example/users/olha',
          displayName: 'Ольга Н.',
        }),
      );
    });

    it('stores nothing when the document names another actor', async () => {
      const made = make({
        document: person('https://elsewhere.example/users/someone', 'Хтось'),
      });
      await made.processor.process(job('document'));
      expect(made.upsertRemote).not.toHaveBeenCalled();
    });

    it('stores nothing when no actor answers', async () => {
      const made = make({ document: null });
      await made.processor.process(job('document'));
      expect(made.upsertRemote).not.toHaveBeenCalled();
    });

    it('fails to be tried again when the document doesn’t come, naming no server', async () => {
      const made = make();
      const silent = new Error(
        'Failed to fetch https://elsewhere.example/users/olha',
      );
      silent.name = 'FetchError';
      made.lookupObject.mockRejectedValueOnce(silent);

      await expect(made.processor.process(job('document'))).rejects.toThrow(
        "The document of actor-1 didn't come: FetchError",
      );
      expect(made.upsertRemote).not.toHaveBeenCalled();
    });

    describe('when its server answers that there is none', () => {
      /** As Fedify looks it up: its document by the loader it is given, which fails. */
      const answering = (status: number | null) => {
        const made = make();
        made.documentLoader.mockRejectedValue(
          status === null
            ? new Error('Timed out')
            : new FetchError(
                'https://elsewhere.example/users/olha',
                `HTTP ${status}`,
                new Response(null, { status }),
              ),
        );
        made.lookupObject.mockImplementation(
          async (
            uri: string,
            options: { documentLoader: (url: string) => Promise<unknown> },
          ) => {
            await options.documentLoader(uri).catch(() => undefined);
            return null;
          },
        );
        return made;
      };

      it.each([404, 410])(
        'notes it read on %i, so it isn’t queued again at every start',
        async (status) => {
          const made = answering(status);
          await made.processor.process(job('document'));
          expect(made.upsertRemote).not.toHaveBeenCalled();
          expect(made.actors.update).toHaveBeenCalledExactlyOnceWith(
            { id: 'actor-1' },
            { documentReadAt: expect.any(Function) },
          );
        },
      );

      it.each([null, 403, 500, 503])(
        'leaves it unread otherwise (%s): it may come later',
        async (status) => {
          const made = answering(status);
          await made.processor.process(job('document'));
          expect(made.upsertRemote).not.toHaveBeenCalled();
          expect(made.actors.update).not.toHaveBeenCalled();
        },
      );
    });

    it('asks nothing of a blocked server', async () => {
      const made = make({
        blocked: true,
        document: person('https://elsewhere.example/users/olha', 'Ольга'),
      });
      await made.processor.process(job('document'));
      expect(made.lookupObject).not.toHaveBeenCalled();
      expect(made.upsertRemote).not.toHaveBeenCalled();
    });
  });

  describe('a job given up on', () => {
    const failed = (attemptsMade: number) =>
      ({
        id: 'pictures_actor-1',
        name: 'pictures',
        data: { actorId: 'actor-1' },
        attemptsMade,
        opts: { attempts: 6 },
      }) as Job<RemotePicturesJobData, void, RemoteActorJobName>;

    it('is logged once, after its last try, with ids only', () => {
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const { processor } = make();
      const error = new Error('Pictures of actor-1 may still come');

      processor.onFailed(failed(3), error);
      expect(warn).not.toHaveBeenCalled();

      processor.onFailed(failed(6), error);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        'Gave up on pictures_actor-1: Pictures of actor-1 may still come',
      );
    });
  });
});
