import { ConfigService } from '@nestjs/config';
import { InstanceUrls } from './instance-urls.js';

const urls = (base: string, domain: string) =>
  new InstanceUrls(
    new ConfigService({ INSTANCE_URL: base, INSTANCE_DOMAIN: domain }),
  );

describe('InstanceUrls', () => {
  const prod = urls('https://pletyvo.example', 'pletyvo.example');
  const dev = urls('http://localhost:3000', 'localhost:3000');

  it('builds actor ids and collections for people and groups', () => {
    expect(prod.actor('person', 'ivan')).toBe(
      'https://pletyvo.example/users/ivan',
    );
    expect(prod.actor('group', 'kyiv_cats')).toBe(
      'https://pletyvo.example/groups/kyiv_cats',
    );
    expect(prod.inbox('person', 'ivan')).toBe(
      'https://pletyvo.example/users/ivan/inbox',
    );
    expect(prod.outbox('group', 'kyiv_cats')).toBe(
      'https://pletyvo.example/groups/kyiv_cats/outbox',
    );
    expect(prod.followers('person', 'ivan')).toBe(
      'https://pletyvo.example/users/ivan/followers',
    );
    expect(prod.following('person', 'ivan')).toBe(
      'https://pletyvo.example/users/ivan/following',
    );
    expect(prod.sharedInbox()).toBe('https://pletyvo.example/inbox');
  });

  it('builds a persona’s address under personas', () => {
    expect(prod.actor('persona', 'p_abc123def456')).toBe(
      'https://pletyvo.example/personas/p_abc123def456',
    );
    expect(prod.inbox('persona', 'p_abc123def456')).toBe(
      'https://pletyvo.example/personas/p_abc123def456/inbox',
    );
  });

  it('builds post addresses from the id alone', () => {
    const id = '019b0a8e-5f3c-7d2a-9b1e-4c6d8e0f1a2b';
    expect(prod.post(id)).toBe(`https://pletyvo.example/posts/${id}`);
  });

  it('builds the addresses of encrypted messages between servers', () => {
    const id = '019b0a8e-5f3c-7d2a-9b1e-4c6d8e0f1a2b';
    expect(prod.message(id)).toBe(
      `https://pletyvo.example/e2ee/messages/${id}`,
    );
    expect(prod.e2eeKeys('ivan')).toBe(
      'https://pletyvo.example/e2ee/keys/ivan',
    );
    expect(prod.e2eeChatKey(id)).toBe(
      `https://pletyvo.example/e2ee/chat-keys/${id}`,
    );
    expect(prod.e2eeOutbox('ivan')).toBe(
      'https://pletyvo.example/e2ee/outbox/ivan',
    );
    expect(prod.e2eeFile(id)).toBe(`https://pletyvo.example/e2ee/files/${id}`);
    expect(dev.message(id)).toBe(`http://localhost:3000/e2ee/messages/${id}`);
    // Ids and names that are not ones never make an address.
    expect(() => prod.message('../admin')).toThrow();
    expect(() => prod.e2eeChatKey('x')).toThrow();
    expect(() => prod.e2eeFile('x')).toThrow();
    expect(() => prod.e2eeKeys('Ivan/..')).toThrow();
    expect(() => prod.e2eeOutbox('')).toThrow();
  });

  it('builds handles and WebFinger resources with the domain, port included', () => {
    expect(prod.handle('ivan')).toBe('@ivan@pletyvo.example');
    expect(prod.acct('ivan')).toBe('acct:ivan@pletyvo.example');
    expect(dev.handle('ivan')).toBe('@ivan@localhost:3000');
    expect(dev.actor('person', 'ivan')).toBe(
      'http://localhost:3000/users/ivan',
    );
  });

  it('builds discovery addresses', () => {
    expect(prod.webFinger()).toBe(
      'https://pletyvo.example/.well-known/webfinger',
    );
    expect(prod.nodeInfoDiscovery()).toBe(
      'https://pletyvo.example/.well-known/nodeinfo',
    );
    expect(prod.nodeInfo()).toBe('https://pletyvo.example/nodeinfo/2.1');
  });

  it.each(['Ivan', 'iv', 'ivan/../admin', 'ivan?x=1', 'ivan%2F', ''])(
    'refuses to build an address from %j',
    (name) => {
      expect(() => prod.actor('person', name)).toThrow(
        /Not a valid local name/,
      );
      expect(() => prod.handle(name)).toThrow(/Not a valid local name/);
    },
  );

  it('refuses a post id that is not a UUID', () => {
    expect(() => prod.post('../users/ivan')).toThrow(/Not a lower-case UUID/);
    expect(() => prod.post('019B0A8E-5F3C-7D2A-9B1E-4C6D8E0F1A2B')).toThrow();
  });

  it('names a person’s Follow activities after the person', () => {
    const id = '019b0a8e-5f3c-7d2a-9b1e-4c6d8e0f1a2b';
    expect(prod.followActivity('ivan', id)).toBe(
      `https://pletyvo.example/users/ivan#follows/${id}`,
    );
    expect(() => prod.followActivity('ivan', '../x')).toThrow(
      /Not a lower-case UUID/,
    );
    expect(() => prod.followActivity('Ivan', id)).toThrow(
      /Not a valid local name/,
    );
  });

  it('names a person’s Like activities after the person', () => {
    const id = '019b0a8e-5f3c-7d2a-9b1e-4c6d8e0f1a2b';
    expect(prod.likeActivity('ivan', id)).toBe(
      `https://pletyvo.example/users/ivan#likes/${id}`,
    );
    expect(() => prod.likeActivity('ivan', '../x')).toThrow(
      /Not a lower-case UUID/,
    );
    expect(() => prod.likeActivity('Ivan', id)).toThrow(
      /Not a valid local name/,
    );
  });

  it('reads local names out of handles, and nothing out of other servers', () => {
    expect(prod.localName('olena')).toBe('olena');
    expect(prod.localName('@Olena')).toBe('olena');
    expect(prod.localName(`@olena@${prod.domain}`)).toBe('olena');
    expect(prod.localName(`olena@${prod.domain.toUpperCase()}`)).toBe('olena');
    expect(prod.localName('@olena@elsewhere.example')).toBeNull();
    expect(prod.localName('a@b@c')).toBeNull();
    expect(prod.localName('')).toBeNull();
  });
});
