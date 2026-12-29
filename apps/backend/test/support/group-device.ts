import { randomUUID } from 'node:crypto';
import {
  type AccountRecord,
  accountRecordFromJson,
  type AttachmentRef,
  createGroupKey,
  decryptGroupMessage,
  decryptGroupReaction,
  encryptFile,
  encryptGroupMessage,
  encryptGroupReaction,
  fromBase64Url,
  generateFileKey,
  groupDepartureToJson,
  groupInviteToJson,
  groupKeyFromJson,
  groupKeyToJson,
  groupWrapFromJson,
  groupWrapToJson,
  type KeyHolder,
  openGroupKey,
  openGroupProfile,
  openInviteProfile,
  pickGroupKey,
  sealGroupProfile,
  sealInviteProfile,
  type SignedGroupProfile,
  signGroupDeparture,
  signGroupInvite,
  signGroupProfile,
  toBase64Url,
} from '@pletyvo/e2ee';
import type {
  GroupChatDetails,
  GroupChatView,
  GroupMessagePage,
  GroupMessageView,
  GroupReactionList,
} from '../../src/group-chats/group-chat.views.js';
import type { Response } from 'supertest';
import type { TestApp } from './app.js';
import type { Device } from './e2ee-device.js';

/** What the API answers, once through JSON: dates are text. */
type Json<T> = T extends Date
  ? string
  : T extends (infer Item)[]
    ? Json<Item>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;
export type ChatJson = Json<GroupChatView>;
export type DetailsJson = Json<GroupChatDetails>;
export type PageJson = Json<GroupMessagePage>;
export type MessageJson = Json<GroupMessageView>;
export type ReactionsJson = Json<GroupReactionList>;

export const GROUPS = '/api/v1/group-chats';

/** A request under way: awaited, or first checked for its status. */
export interface Asked extends PromiseLike<Response> {
  expect(status: number): Asked;
}

/** Whose device it is: what `Device` has of its person, wherever they live. */
export type Holder = Pick<
  Device,
  'actor' | 'keyVersion' | 'keys' | 'record'
> & {
  person: { account: { username: string }; auth: Record<string, string> };
};

/**
 * A person's device in group chats: the reference client of
 * `/group-chats`, over HTTP only. It takes other people's records as the
 * server hands them: what the app checks first is the app's to test.
 */
export class GroupDevice<Whose extends Holder = Device> {
  /** What this device keeps to itself: the chat keys it made or opened. */
  readonly chatKeys = new Map<string, Uint8Array>();
  signedProfile: SignedGroupProfile | null = null;

  constructor(
    protected readonly t: TestApp,
    readonly device: Whose,
  ) {}

  get holder(): KeyHolder {
    const { actor, keyVersion, keys } = this.device;
    return { actor, keyVersion, keys };
  }

  get(path: string): Asked {
    return this.t
      .http()
      .get(GROUPS + path)
      .set(this.device.person.auth);
  }
  post(path: string, body: object = {}): Asked {
    return this.t
      .http()
      .post(GROUPS + path)
      .set(this.device.person.auth)
      .send(body);
  }
  put(path: string, body: object): Asked {
    return this.t
      .http()
      .put(GROUPS + path)
      .set(this.device.person.auth)
      .send(body);
  }
  delete(path: string): Asked {
    return this.t
      .http()
      .delete(GROUPS + path)
      .set(this.device.person.auth);
  }

  async list(): Promise<ChatJson[]> {
    return (await this.get('').expect(200)).body.items as ChatJson[];
  }

  async details(chatId: string): Promise<DetailsJson> {
    return (await this.get(`/${chatId}`).expect(200)).body as DetailsJson;
  }

  /** A new group with an encrypted name, and nobody else in it yet. */
  async create(name = 'Плетиво'): Promise<ChatJson> {
    const groupId = randomUUID();
    const made = await createGroupKey({
      groupId,
      creator: this.holder,
      roster: 1,
      members: [this.device.record],
    });
    const { keyId } = made.envelope;
    this.chatKeys.set(keyId, made.chatKey);
    this.signedProfile = signGroupProfile({
      groupId,
      owner: this.holder,
      number: 1,
      profile: { name, avatar: null },
    });
    const { body } = await this.post('', {
      groupId,
      key: {
        envelope: groupKeyToJson(made.envelope),
        wraps: made.wraps.map(groupWrapToJson),
      },
      profile: toBase64Url(
        await sealGroupProfile({
          groupId,
          chatKey: made.chatKey,
          keyId,
          signed: this.signedProfile,
        }),
      ),
    }).expect(200);
    return body as ChatJson;
  }

  /** The body that invites `other`, as this device signs it. */
  async invitation(chat: ChatJson, other: Holder) {
    const { chat: now } = await this.details(chat.id);
    return {
      username: other.person.account.username,
      invite: groupInviteToJson(
        signGroupInvite({
          groupId: chat.groupId,
          owner: this.holder,
          member: other.record,
          roster: now.roster,
        }),
      ),
      profile: toBase64Url(
        await sealInviteProfile({
          groupId: chat.groupId,
          member: other.record,
          signed: this.signedProfile!,
        }),
      ),
    };
  }

  async invite(chat: ChatJson, other: Holder): Promise<void> {
    await this.post(
      `/${chat.id}/invitations`,
      await this.invitation(chat, other),
    ).expect(204);
  }

  /** The name an invitation shows this person. */
  async invitedTo(chat: ChatJson): Promise<string> {
    const { profile } = await openInviteProfile({
      groupId: chat.groupId,
      self: this.holder,
      owner: chat.owner.url,
      recordOf: await this.records(chat, chat.owner.url, 1),
      sealed: fromBase64Url(chat.invite!.profile),
    });
    return profile.name;
  }

  async join(chat: ChatJson): Promise<ChatJson> {
    return (await this.post(`/${chat.id}/join`).expect(200)).body as ChatJson;
  }

  async record(
    chat: ChatJson,
    actor: string,
    keyVersion: number,
  ): Promise<AccountRecord> {
    const { body } = await this.post(`/${chat.id}/records`, {
      of: [{ actor, keyVersion }],
    }).expect(200);
    return accountRecordFromJson(body.items[0].record);
  }

  private async records(chat: ChatJson, actor: string, keyVersion: number) {
    const record = await this.record(chat, actor, keyVersion);
    return (version: number) => (version === keyVersion ? record : undefined);
  }

  /** The body of a new chat key for the members there are now. */
  async newKey(chat: ChatJson, change: { roster?: number } = {}) {
    const now = await this.details(chat.id);
    const members = await Promise.all(
      now.members
        .filter((member) => member.state === 'member')
        .map((member) =>
          this.record(chat, member.actor.url, member.keyVersion),
        ),
    );
    const made = await createGroupKey({
      groupId: chat.groupId,
      creator: this.holder,
      roster: change.roster ?? now.chat.roster,
      members,
    });
    this.chatKeys.set(made.envelope.keyId, made.chatKey);
    return {
      keyId: made.envelope.keyId,
      body: {
        envelope: groupKeyToJson(made.envelope),
        wraps: made.wraps.map(groupWrapToJson),
      },
    };
  }

  /** The key to send with now, made if there is none. */
  async sendKey(chat: ChatJson): Promise<string> {
    const { members } = await this.details(chat.id);
    const { body } = await this.get(`/${chat.id}/keys`).expect(200);
    await this.openAll(chat, body.items);
    const picked = pickGroupKey(
      (body.items as { envelope: unknown }[]).map(({ envelope }) =>
        groupKeyFromJson(envelope),
      ),
      members
        .filter((member) => member.state === 'member')
        .map((member) => ({
          member: member.actor.url,
          keyVersion: member.keyVersion,
        })),
    );
    if (picked) return picked.keyId;
    const made = await this.newKey(chat);
    await this.post(`/${chat.id}/keys`, made.body).expect(204);
    return made.keyId;
  }

  private async openAll(
    chat: ChatJson,
    items: { envelope: unknown; wrap: unknown }[],
  ): Promise<void> {
    for (const item of items) {
      const envelope = groupKeyFromJson(item.envelope);
      if (this.chatKeys.has(envelope.keyId)) continue;
      this.chatKeys.set(
        envelope.keyId,
        await openGroupKey(envelope, groupWrapFromJson(item.wrap), {
          groupId: chat.groupId,
          self: this.holder,
          creatorRecord: await this.record(
            chat,
            envelope.creator,
            envelope.creatorKeyVersion,
          ),
        }),
      );
    }
  }

  /** Encrypts a file and uploads it for the chat. */
  async upload(chat: ChatJson, bytes: Uint8Array): Promise<AttachmentRef> {
    const key = generateFileKey();
    const { body } = await this.uploadBytes(
      chat,
      await encryptFile(key, bytes),
    ).expect(201);
    return {
      id: (body as { ref: string }).ref,
      key: toBase64Url(key),
      name: 'photo.jpg',
      type: 'image/jpeg',
      size: bytes.length,
    };
  }

  uploadBytes(chat: ChatJson, encrypted: Uint8Array) {
    return this.t
      .http()
      .post(`${GROUPS}/${chat.id}/attachments`)
      .set(this.device.person.auth)
      .attach('file', Buffer.from(encrypted), 'file');
  }

  /** The body of a reaction to the message, under the key to send with now. */
  async reaction(chat: ChatJson, message: MessageJson, emoji: string) {
    const keyId = await this.sendKey(chat);
    const ciphertext = await encryptGroupReaction({
      groupId: chat.groupId,
      chatKey: this.chatKeys.get(keyId)!,
      keyId,
      messageClientId: message.clientId!,
      messageSender: message.senderUri,
      reactor: this.holder,
      emoji,
      sentAt: new Date().toISOString(),
    });
    return { keyId, ciphertext: toBase64Url(ciphertext) };
  }

  async react(
    chat: ChatJson,
    message: MessageJson,
    emoji: string,
  ): Promise<ReactionsJson> {
    const { body } = await this.put(
      `/${chat.id}/messages/${message.id}/reaction`,
      await this.reaction(chat, message, emoji),
    ).expect(200);
    return body as ReactionsJson;
  }

  /** Who reacted to the message with what, as this device opens it. */
  async reactions(chat: ChatJson, message: MessageJson): Promise<string[]> {
    await this.sendKey(chat);
    const { items } = await this.page(chat, '?limit=50');
    const row = items.find((one) => one.id === message.id)!;
    return Promise.all(
      row.reactions.map(async (one) => {
        const { emoji } = await decryptGroupReaction({
          groupId: chat.groupId,
          chatKey: this.chatKeys.get(one.keyId)!,
          keyId: one.keyId,
          messageClientId: message.clientId!,
          messageSender: message.senderUri,
          reactorRecord: await this.record(chat, one.actorUri, 1),
          ciphertext: fromBase64Url(one.ciphertext),
        });
        return `${one.actorUri.split('/').at(-1)} ${emoji}`;
      }),
    );
  }

  /** The body of a message under `keyId`, which this device has. */
  async sealed(
    chat: ChatJson,
    keyId: string,
    text: string,
    attachments: AttachmentRef[] = [],
  ) {
    const clientId = randomUUID();
    const ciphertext = await encryptGroupMessage({
      groupId: chat.groupId,
      chatKey: this.chatKeys.get(keyId)!,
      keyId,
      clientId,
      sender: this.holder,
      payload: {
        v: 1,
        type: 'text',
        text,
        sentAt: new Date().toISOString(),
        attachments,
      },
    });
    return {
      clientId,
      keyId,
      ciphertext: toBase64Url(ciphertext),
      attachmentIds: attachments.map((file) => file.id),
    };
  }

  async send(
    chat: ChatJson,
    text: string,
    attachments: AttachmentRef[] = [],
  ): Promise<MessageJson> {
    const body = await this.sealed(
      chat,
      await this.sendKey(chat),
      text,
      attachments,
    );
    return (await this.post(`/${chat.id}/messages`, body).expect(200))
      .body as MessageJson;
  }

  async page(chat: ChatJson, query = ''): Promise<PageJson> {
    return (await this.get(`/${chat.id}/messages${query}`).expect(200))
      .body as PageJson;
  }

  /** Every text and line of the page, oldest first: `alice: hi`, `(bob joined)`. */
  async read(chat: ChatJson): Promise<string[]> {
    const { items } = await this.page(chat, '?limit=50');
    const ids = [...new Set(items.flatMap((row) => row.keyId ?? []))];
    if (ids.length > 0) {
      const { body } = await this.get(
        `/${chat.id}/keys?ids=${ids.join(',')}`,
      ).expect(200);
      await this.openAll(chat, body.items);
    }
    const nameOf = (uri: string) => uri.split('/').at(-1)!;
    const lines: string[] = [];
    for (const row of items.toReversed()) {
      const from = nameOf(row.senderUri);
      if (row.event) {
        const { kind, subjectUri } = row.event;
        lines.push(
          `(${from} ${kind}${subjectUri ? ' ' + nameOf(subjectUri) : ''})`,
        );
        continue;
      }
      const payload = await decryptGroupMessage({
        groupId: chat.groupId,
        chatKey: this.chatKeys.get(row.keyId!)!,
        keyId: row.keyId!,
        clientId: row.clientId!,
        senderRecord: await this.record(chat, row.senderUri, 1),
        ciphertext: fromBase64Url(row.ciphertext!),
      });
      lines.push(`${from}: ${payload.type === 'text' ? payload.text : ''}`);
    }
    return lines;
  }

  /** The group's name, as this member's device opens it. */
  async name(chat: ChatJson): Promise<string> {
    const { body } = await this.get(`/${chat.id}/profile`).expect(200);
    const [record] = (body.records as { record: unknown }[])
      .map((item) => accountRecordFromJson(item.record))
      .filter((item) => item.actor === chat.owner.url);
    await this.openAll(chat, [body.key]);
    const keyId = body.key.envelope.keyId as string;
    const opened = await openGroupProfile({
      groupId: chat.groupId,
      chatKey: this.chatKeys.get(keyId)!,
      keyId,
      owner: chat.owner.url,
      recordOf: () => record,
      ciphertext: fromBase64Url(body.ciphertext as string),
    });
    this.signedProfile = opened.signed;
    return opened.profile.name;
  }

  /** Someone out of the group: themselves, or anyone by its owner. */
  async departure(chat: ChatJson, who: Holder) {
    const { members } = await this.details(chat.id);
    const member = members.find((item) => item.actor.url === who.actor)!;
    return {
      memberId: member.actor.id,
      proof: groupDepartureToJson(
        signGroupDeparture({
          groupId: chat.groupId,
          by: this.holder,
          member: who.actor,
          memberKeyVersion: member.keyVersion,
        }),
      ),
    };
  }
}
