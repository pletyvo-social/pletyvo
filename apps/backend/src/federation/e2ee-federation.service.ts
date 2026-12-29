import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, Not } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import type { Conversation } from '../conversations/conversation.entity.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { formatRetention } from '../conversations/message-retention.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import type { EnvelopeInput } from '../e2ee/e2ee.schemas.js';
import type { AccountRecordView } from '../e2ee/e2ee.views.js';
import { FollowsService } from '../follows/follows.service.js';
import { RemoteGroupFile } from '../group-chats/remote-group-chat.entity.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import type { CatchUpPage, CatchUpQuery } from './e2ee-federation.schemas.js';

/**
 * What this server hands another Pletyvo server for encrypted messages,
 * each for `signer` (the actor whose key signed the request) alone: a
 * person's key record, a chat key, the messages a person sent them, a
 * file. Whatever is refused is a 404, the same for every reason, so a
 * block, a hidden profile and nothing being there look alike.
 */
@Injectable()
export class E2eeFederation {
  constructor(
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly accounts: E2eeAccounts,
    private readonly conversations: ConversationsService,
    private readonly follows: FollowsService,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  /**
   * A person's public key record: the current version for anyone signed
   * whom they have not blocked (it is how a stranger starts a request),
   * an older one only for who has a chat key the person made under it.
   * Nothing of a person other servers can't see, but to their friends,
   * who count as signed in.
   */
  async keyRecord(
    signer: Actor,
    username: string,
    version?: number,
  ): Promise<AccountRecordView> {
    const person = await this.seenPerson(username, signer);
    const record =
      version === undefined
        ? await this.accounts.current(person.id)
        : await this.accounts.version(person.id, version);
    if (!record) throw new NotFoundException();
    if (!record.current) {
      const conversation = await this.conversations.between(
        person.id,
        signer.id,
      );
      if (
        !conversation ||
        !(await this.conversations.hasKeyUnder(
          conversation.id,
          person.id,
          record.keyVersion,
        ))
      )
        throw new NotFoundException();
    }
    return this.accounts.recordView(record, person.uri);
  }

  /** A chat key's envelope, for the other person of its conversation. */
  async chatKey(signer: Actor, keyId: string): Promise<EnvelopeInput> {
    const found = await this.conversations.key(keyId);
    if (!found) throw new NotFoundException();
    await this.localPersonOf(found.conversation, signer);
    return found.key.envelope;
  }

  /**
   * A page of what the person sent `signer`, oldest first, for a server
   * that missed some: a deleted message is in it, empty. Nothing of a
   * person other servers can't see, but to their friends, as what
   * MessageFederation sends: what it held back stays here.
   */
  async outbox(
    signer: Actor,
    username: string,
    { after, limit }: CatchUpQuery,
  ): Promise<CatchUpPage> {
    const person = await this.seenPerson(username, signer);
    const conversation = await this.conversations.between(person.id, signer.id);
    if (!conversation) throw new NotFoundException();
    const { items, hasMore } = await this.conversations.sentAfter(
      conversation.id,
      person.id,
      after ?? null,
      limit,
    );
    const files = await this.conversations.attachmentsOf(
      items.map((message) => message.id),
    );
    return {
      v: 1,
      accepted: conversation.acceptedAt !== null,
      items: items.map((message) => ({
        // Message ids sort by when they were stored here.
        cursor: message.id,
        uri: message.uri,
        clientId: message.clientId,
        keyId: message.keyId,
        ciphertext: message.ciphertext?.toString('base64url') ?? null,
        attachments: (files.get(message.id) ?? []).map((file) => ({
          id: file.id,
          size: file.byteSize,
        })),
        deleted: message.deletedAt !== null,
        ...(message.retentionMinutes === null
          ? {}
          : { retention: formatRetention(message.retentionMinutes) }),
      })),
      ...(conversation.messageRetentionChosenAt
        ? {
            chatRetention: {
              value: formatRetention(conversation.messageRetentionMinutes),
              chosenAt: conversation.messageRetentionChosenAt.toISOString(),
            },
          }
        : {}),
      next: hasMore ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /**
   * Where an encrypted file of a message is stored, for the other person
   * of its conversation, while the message is there; or what someone here
   * uploads for a group chat of `signer`'s, until their server has it.
   */
  async file(signer: Actor, attachmentId: string): Promise<string> {
    const offered = await this.db.getRepository(RemoteGroupFile).findOneBy({
      ownerId: signer.id,
      id: attachmentId,
      uploaderId: Not(IsNull()),
    });
    if (offered) return offered.storageKey;
    const found = await this.conversations.sentFile(attachmentId);
    const storageKey = found?.file.storageKey;
    if (!found || !storageKey) throw new NotFoundException();
    const sender = await this.localPersonOf(found.conversation, signer);
    if (sender.id !== found.file.uploaderActorId) throw new NotFoundException();
    return storageKey;
  }

  /**
   * `person()`, when other servers can see them, or `signer` is their
   * friend, who counts as signed in.
   */
  private async seenPerson(username: string, signer: Actor): Promise<Actor> {
    const person = await this.person(username, signer);
    if (
      !(await this.profiles.settingsIfVisible(person.id, null)) &&
      (await this.follows.friendship(person.id, signer.id)) !== 'friends'
    )
      throw new NotFoundException();
    return person;
  }

  /** A person of this server by name, who has not blocked `signer`. */
  private async person(username: string, signer: Actor): Promise<Actor> {
    const person = await this.actors.findLocal(username);
    if (
      !person ||
      person.type !== 'person' ||
      (await this.conversations.isBlocked(person.id, signer.id))
    )
      throw new NotFoundException();
    return person;
  }

  /**
   * The conversation's person of this server, when `signer` is its other
   * person and they have not blocked them.
   */
  private async localPersonOf(
    conversation: Conversation,
    signer: Actor,
  ): Promise<Actor> {
    const { actorLowId, actorHighId } = conversation;
    const localId =
      signer.id === actorLowId
        ? actorHighId
        : signer.id === actorHighId
          ? actorLowId
          : null;
    const local = localId && (await this.actors.findById(localId));
    if (
      !local ||
      local.domain !== null ||
      (await this.conversations.isBlocked(local.id, signer.id))
    )
      throw new NotFoundException();
    return local;
  }
}
