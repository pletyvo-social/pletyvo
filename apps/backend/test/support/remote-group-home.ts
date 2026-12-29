import { randomBytes, randomUUID } from 'node:crypto';
import type { TestApp } from './app.js';
import { deliver, remoteActivity } from './remote-friends.js';
import {
  GROUP_NOTICE_TYPE,
  type GroupNoticeJson,
  type Standing,
} from './remote-group-device.js';
import { type Answer, RemoteServer, Reply } from './remote-server.js';

const text = (bytes: number) => randomBytes(bytes).toString('base64url');

/** An error of the API between servers, as Pletyvo answers it. */
export const refusal = (status: number, errorCode: string) => ({
  status,
  body: { statusCode: status, errorCode, message: errorCode },
});

/**
 * A group chat on another Pletyvo server, whose owner is that server's
 * actor: what it tells the app of it, and what it answers the app's people.
 * Nothing in it is really encrypted: the app can't tell.
 */
export class RemoteGroupHome {
  readonly chatId = randomUUID();
  readonly groupId = randomUUID();
  /** What it was asked beside GETs, by whom. */
  get asked() {
    return this.server.sent;
  }

  constructor(
    private readonly t: TestApp,
    readonly server: RemoteServer,
  ) {}

  standing(now: Partial<Standing> = {}): Standing {
    return {
      state: 'member',
      muted: false,
      unreadCount: 0,
      roster: 2,
      memberCount: 2,
      messageRetention: '90d',
      lastMessageId: null,
      lastMessageAt: new Date().toISOString(),
      profileNumber: 1,
      profile: null,
      ...now,
    };
  }

  invited(): Standing {
    return this.standing({ state: 'invited', roster: 1, memberCount: 1 });
  }

  /** `GroupChat` as that server's API answers it. */
  chat(now: Standing) {
    return {
      id: this.chatId,
      groupId: this.groupId,
      owner: this.summary(this.server.actorId, 'Oksana there'),
      ...now,
      invite:
        now.state === 'invited'
          ? {
              invite: {
                v: 1,
                groupId: this.groupId,
                owner: this.server.actorId,
                ownerKeyVersion: 1,
                member: 'https://any.example/users/one',
                memberKeyVersion: 1,
                memberKeys: text(32),
                roster: now.roster,
                signature: text(3373),
              },
              profile: text(5244),
              fromFriend: true,
            }
          : null,
    };
  }

  /** A person as that server shows them, with ids and pictures of its own. */
  summary(uri: string, displayName: string) {
    const { host } = new URL(uri);
    const username = uri.split('/').at(-1)!;
    return {
      id: randomUUID(),
      type: 'person',
      username,
      handle: `@${username}@${host}`,
      displayName,
      verified: true,
      url: uri,
      banned: false,
      avatar: {
        id: randomUUID(),
        url: `${this.server.origin}/media/picture.webp`,
        smallUrl: `${this.server.origin}/media/small.webp`,
        width: 10,
        height: 10,
        blurhash: null,
        altText: null,
      },
      persona: null,
    };
  }

  message(senderUri: string, mine = false) {
    return {
      id: randomUUID(),
      conversationId: this.chatId,
      senderUri,
      mine,
      clientId: randomUUID(),
      keyId: randomUUID(),
      ciphertext: text(300),
      attachments: [],
      createdAt: new Date().toISOString(),
      deletedAt: null,
      expiresAt: null,
      retention: null,
      reactions: [],
      event: null,
    };
  }

  /** What GETs of a path of this chat answer: JSON, or a refusal. */
  serve(path: string, answer: object | (() => object)): void {
    this.server.serveWith(this.path(path), () => {
      const now = typeof answer === 'function' ? answer() : answer;
      return 'status' in now && 'body' in now
        ? new Reply(now.status as number, now.body)
        : now;
    });
  }

  /** What another request of a path of this chat answers: nothing is a 204. */
  answer(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    reply: (body: unknown) => Answer | Promise<Answer>,
  ): void {
    this.server.answer(method, this.path(path), (_url, body) => reply(body));
  }

  path = (path: string) => `/group-chats-api/chats/${this.chatId}${path}`;

  /** The server says what happened, signed by the owner (or by `by`). */
  async tell(
    people: { member: string; now: Standing | null }[],
    {
      by = this.server.actorId,
      keyId,
      ...about
    }: Partial<GroupNoticeJson> & { by?: string; keyId?: string } = {},
  ): Promise<void> {
    const content = {
      v: 1,
      chatId: this.chatId,
      groupId: this.groupId,
      what: 'changed',
      at: new Date().toISOString(),
      people,
      ...about,
    };
    const to = people.map(({ member }) => member);
    const activity = {
      ...remoteActivity(this.server, 'Update', {
        id: `${by}#notice/${randomUUID()}`,
        type: 'ChatMessage',
        attributedTo: by,
        to,
        mediaType: GROUP_NOTICE_TYPE,
        content: JSON.stringify(content),
      }),
      '@context': [
        'https://www.w3.org/ns/activitystreams',
        {
          litepub: 'http://litepub.social/ns#',
          ChatMessage: 'litepub:ChatMessage',
        },
      ],
      actor: by,
      to,
    };
    const status = await deliver(
      this.t,
      this.server,
      '/inbox',
      activity,
      keyId,
    );
    if (status !== 202) throw new Error(`The inbox answered ${status}`);
  }

  /** What it answers for the chat from now on, read when it is asked. */
  serveChat(now: Standing, members: object[] = []): void {
    this.serve('', () => ({
      at: new Date().toISOString(),
      chat: this.chat(now),
      members,
    }));
  }

  /** Someone in the group, as its server lists them. */
  member(
    uri: string,
    displayName: string,
    state: Standing['state'] = 'member',
  ) {
    return {
      actor: this.summary(uri, displayName),
      state,
      keyVersion: 1,
      invite: null,
    };
  }

  /** The person is invited, and the app reads the invitation. */
  async invite(member: string): Promise<void> {
    this.serveChat(this.invited());
    await this.tell([{ member, now: this.invited() }], {
      what: 'invited',
      sender: this.server.actorId,
    });
  }
}
