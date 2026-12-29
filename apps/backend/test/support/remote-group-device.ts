import { type RemotePletyvo } from './remote-pletyvo.js';
import type { Response } from 'supertest';
import type { TestApp } from './app.js';
import {
  type Asked,
  type ChatJson,
  GroupDevice,
  type Holder,
} from './group-device.js';
import { remoteHandle, signedApi } from './remote-friends.js';
import type { Received, RemoteServer } from './remote-server.js';

/** The API between servers for people of other servers in group chats here. */
export const GROUPS_API = '/group-chats-api/chats';

/** The media type of what a group's server tells the servers of its people. */
export const GROUP_NOTICE_TYPE = 'application/vnd.pletyvo.group-chat+json';

/** Where a person stands in a group, as its server tells theirs. */
export interface Standing {
  state: 'invited' | 'member';
  muted: boolean;
  unreadCount: number;
  roster: number;
  memberCount: number;
  messageRetention: string;
  lastMessageId: string | null;
  lastMessageAt: string;
  profileNumber: number;
  profile: { keyId: string; number: number } | null;
}

export interface GroupNoticeJson {
  v: 1;
  chatId: string;
  groupId: string;
  what: string;
  at: string;
  messageId?: string;
  keyId?: string;
  sender?: string;
  people: { member: string; now: Standing | null }[];
}

/** What an activity says of a group chat; null for any other activity. */
export function groupNoticeOf(activity: Received): GroupNoticeJson | null {
  const object = activity.object as
    { mediaType?: string; content?: string } | undefined;
  return object?.mediaType === GROUP_NOTICE_TYPE
    ? (JSON.parse(object.content!) as GroupNoticeJson)
    : null;
}

/** The group chat notices the server's inboxes received, oldest first. */
export const groupNotices = (server: RemoteServer): GroupNoticeJson[] =>
  server.received.flatMap((activity) => groupNoticeOf(activity) ?? []);

/**
 * The device of someone on another Pletyvo server, in a group of the app:
 * what it asks, their server signs with their key and asks the app.
 */
export class RemoteGroupDevice extends GroupDevice<Holder> {
  constructor(
    t: TestApp,
    readonly pletyvo: RemotePletyvo,
  ) {
    super(t, holderOf(pletyvo));
  }

  override get(path: string): Asked {
    return this.ask('GET', path);
  }
  override post(path: string, body: object = {}): Asked {
    return this.ask('POST', path, body);
  }
  override put(path: string, body: object): Asked {
    return this.ask('PUT', path, body);
  }
  override delete(path: string): Asked {
    return this.ask('DELETE', path);
  }

  /** Between servers a join says when it was read, too. */
  override async join(chat: ChatJson): Promise<ChatJson> {
    return (await this.post(`/${chat.id}/join`).expect(200)).body.chat;
  }

  private ask(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: object,
  ): Asked {
    return asked(
      signedApi(this.t, this.pletyvo.server, method, GROUPS_API + path, body),
    );
  }
}

/** The person of a `RemotePletyvo`, their keys as they are when asked. */
function holderOf(pletyvo: RemotePletyvo): Holder {
  return {
    get actor() {
      return pletyvo.server.actorId;
    },
    get keyVersion() {
      return pletyvo.record.keyVersion;
    },
    get keys() {
      return pletyvo.keys;
    },
    get record() {
      return pletyvo.record;
    },
    person: { account: { username: remoteHandle(pletyvo.server) }, auth: {} },
  };
}

function asked(answer: Promise<Response>): Asked {
  return Object.assign(answer, {
    expect: (status: number) =>
      asked(
        answer.then((response) => {
          if (response.status !== status)
            throw new Error(
              `expected ${status}, got ${response.status}: ${JSON.stringify(response.body)}`,
            );
          return response;
        }),
      ),
  });
}
