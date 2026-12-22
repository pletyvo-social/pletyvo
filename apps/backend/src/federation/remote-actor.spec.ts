import { generateCryptoKeyPair } from '@fedify/fedify';
import {
  CryptographicKey,
  Endpoints,
  Group,
  Image,
  Person,
  Service,
} from '@fedify/vocab';
import { MAX_SUMMARY_LENGTH } from '../profiles/profile-options.js';
import { toRemoteActor } from './remote-actor.js';

const noFetch = () => Promise.reject(new Error('no network in unit tests'));

describe('toRemoteActor', () => {
  it('keeps what following needs, with the key as PEM', async () => {
    const { publicKey } = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
    const id = new URL('https://Social.Example/users/olena');
    const actor = new Person({
      id,
      preferredUsername: 'olena',
      name: '  Олена  ',
      inbox: new URL('https://social.example/users/olena/inbox'),
      endpoints: new Endpoints({
        sharedInbox: new URL('https://social.example/inbox'),
      }),
      publicKey: new CryptographicKey({
        id: new URL('https://social.example/users/olena#main-key'),
        owner: id,
        publicKey,
      }),
    });
    expect(await toRemoteActor(actor, noFetch, true)).toEqual({
      type: 'person',
      uri: 'https://social.example/users/olena',
      username: 'olena',
      domain: 'social.example',
      inboxUrl: 'https://social.example/users/olena/inbox',
      sharedInboxUrl: 'https://social.example/inbox',
      displayName: 'Олена',
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: expect.stringContaining('BEGIN PUBLIC KEY'),
    });
  });

  it('keeps groups as groups and makes any other actor a person', async () => {
    const values = {
      id: new URL('https://lemmy.example/c/makers'),
      inbox: new URL('https://lemmy.example/c/makers/inbox'),
    };
    expect(await toRemoteActor(new Group(values), noFetch, true)).toMatchObject(
      {
        type: 'group',
        username: null,
        displayName: null,
        sharedInboxUrl: null,
        publicKeyPem: null,
      },
    );
    expect(
      await toRemoteActor(new Service(values), noFetch, true),
    ).toMatchObject({
      type: 'person',
    });
  });

  it('drops a name it can’t show, and refuses an actor without an inbox', async () => {
    const id = new URL('https://social.example/users/x');
    const named = new Person({
      id,
      inbox: new URL('https://social.example/users/x/inbox'),
      name: 'x'.repeat(500),
    });
    expect((await toRemoteActor(named, noFetch, true))?.displayName).toBeNull();
    expect(await toRemoteActor(new Person({ id }), noFetch, true)).toBeNull();
    expect(
      await toRemoteActor(
        new Person({ id, inbox: new URL('ftp://social.example/inbox') }),
        noFetch,
        true,
      ),
    ).toBeNull();
  });

  describe('avatar, cover and bio', () => {
    const base = {
      id: new URL('https://b.example/users/x'),
      inbox: new URL('https://b.example/users/x/inbox'),
    };

    it('reads the avatar, cover and bio', async () => {
      const actor = new Person({
        ...base,
        icon: new Image({ url: new URL('https://b.example/a.webp') }),
        image: new Image({ url: new URL('https://b.example/c.webp') }),
        summary: '<p>Hi <b>there</b></p>',
      });
      expect(await toRemoteActor(actor, noFetch, false)).toMatchObject({
        iconUrl: 'https://b.example/a.webp',
        imageUrl: 'https://b.example/c.webp',
        summary: 'Hi there',
      });
    });

    it('drops pictures that are not https', async () => {
      const actor = new Person({
        ...base,
        icon: new Image({ url: new URL('http://b.example/a.webp') }),
      });
      expect(await toRemoteActor(actor, noFetch, false)).toMatchObject({
        uri: 'https://b.example/users/x',
        iconUrl: null,
      });
    });

    it('a missing icon, image or summary is null', async () => {
      expect(
        await toRemoteActor(new Person(base), noFetch, false),
      ).toMatchObject({ iconUrl: null, imageUrl: null, summary: null });
      expect(
        await toRemoteActor(
          new Person({ ...base, summary: '<p> </p>' }),
          noFetch,
          false,
        ),
      ).toMatchObject({ summary: null });
    });

    it('caps the bio', async () => {
      const actor = new Person({ ...base, summary: 'a'.repeat(10_000) });
      const kept = (await toRemoteActor(actor, noFetch, false))?.summary;
      expect(kept?.length).toBe(MAX_SUMMARY_LENGTH);
    });
  });

  describe('with plain http not allowed', () => {
    const http = {
      id: new URL('http://social.example/users/x'),
      inbox: new URL('http://social.example/users/x/inbox'),
    };

    it('refuses an actor whose id or inbox is not https, and takes it with plain http allowed', async () => {
      expect(await toRemoteActor(new Person(http), noFetch, false)).toBeNull();
      expect(
        await toRemoteActor(
          new Person({
            ...http,
            id: new URL('https://social.example/users/x'),
          }),
          noFetch,
          false,
        ),
      ).toBeNull();
      expect(
        await toRemoteActor(
          new Person({ ...http, inbox: new URL('https://social.example/in') }),
          noFetch,
          false,
        ),
      ).toBeNull();
      expect(
        await toRemoteActor(new Person(http), noFetch, true),
      ).toMatchObject({ uri: 'http://social.example/users/x' });
    });

    it('drops a shared inbox that is not https and keeps the actor', async () => {
      const secure = {
        id: new URL('https://social.example/users/x'),
        inbox: new URL('https://social.example/users/x/inbox'),
      };
      const actor = (sharedInbox: string) =>
        new Person({
          ...secure,
          endpoints: new Endpoints({ sharedInbox: new URL(sharedInbox) }),
        });
      expect(
        await toRemoteActor(
          actor('http://social.example/inbox'),
          noFetch,
          false,
        ),
      ).toMatchObject({ sharedInboxUrl: null });
      expect(
        await toRemoteActor(
          actor('https://social.example/inbox'),
          noFetch,
          false,
        ),
      ).toMatchObject({ sharedInboxUrl: 'https://social.example/inbox' });
      expect(
        await toRemoteActor(
          actor('http://social.example/inbox'),
          noFetch,
          true,
        ),
      ).toMatchObject({ sharedInboxUrl: 'http://social.example/inbox' });
    });
  });
});
