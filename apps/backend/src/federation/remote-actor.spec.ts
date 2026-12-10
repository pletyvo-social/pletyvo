import { generateCryptoKeyPair } from '@fedify/fedify';
import {
  CryptographicKey,
  Endpoints,
  Group,
  Person,
  Service,
} from '@fedify/vocab';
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
    expect(await toRemoteActor(actor, noFetch)).toEqual({
      type: 'person',
      uri: 'https://social.example/users/olena',
      username: 'olena',
      domain: 'social.example',
      inboxUrl: 'https://social.example/users/olena/inbox',
      sharedInboxUrl: 'https://social.example/inbox',
      displayName: 'Олена',
      publicKeyPem: expect.stringContaining('BEGIN PUBLIC KEY'),
    });
  });

  it('keeps groups as groups and makes any other actor a person', async () => {
    const values = {
      id: new URL('https://lemmy.example/c/makers'),
      inbox: new URL('https://lemmy.example/c/makers/inbox'),
    };
    expect(await toRemoteActor(new Group(values), noFetch)).toMatchObject({
      type: 'group',
      username: null,
      displayName: null,
      sharedInboxUrl: null,
      publicKeyPem: null,
    });
    expect(await toRemoteActor(new Service(values), noFetch)).toMatchObject({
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
    expect((await toRemoteActor(named, noFetch))?.displayName).toBeNull();
    expect(await toRemoteActor(new Person({ id }), noFetch)).toBeNull();
    expect(
      await toRemoteActor(
        new Person({ id, inbox: new URL('ftp://social.example/inbox') }),
        noFetch,
      ),
    ).toBeNull();
  });
});
