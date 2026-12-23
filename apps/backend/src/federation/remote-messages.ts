import { Injectable, Logger } from '@nestjs/common';
import type { InboxContext } from '@fedify/fedify';
import {
  type Accept,
  ChatMessage,
  type Create,
  type Delete,
  type EmojiReact,
} from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import type { Conversation } from '../conversations/conversation.entity.js';
import {
  ConversationsService,
  otherOf,
} from '../conversations/conversations.service.js';
import { MessageReactionsService } from '../conversations/message-reactions.service.js';
import { E2eeAccounts } from '../e2ee/e2ee-accounts.service.js';
import { readChatMessage } from './chat-message.js';
import {
  type FederatedActor,
  FederatedActors,
} from './federated-actors.service.js';
import { logFailure } from './federation-logging.js';
import { InboxHandlers, objectOf } from './inbox.handlers.js';
import { readMessageReaction } from './message-reaction.js';
import { RemoteE2ee } from './remote-e2ee.js';
import { toDate } from './temporal.js';

/**
 * Encrypted messages as other Pletyvo servers' activities bring them: a
 * `Create` of a `ChatMessage` is a message for a person here, an `Accept`
 * that names a message says its request was accepted there, a `Delete`
 * takes a message back. Fedify has checked each one's signature, and that
 * its actor signed it. Who may write to whom, and what is kept, is
 * ConversationsService's; nothing here tells the other server what became
 * of what it sent.
 *
 * Each listener answers whether the activity was about a message, taken
 * or ignored on purpose: one that was not goes on to what handles posts
 * and follows (FederationRoutes).
 */
@Injectable()
export class RemoteMessages {
  private readonly logger = new Logger('Federation');

  constructor(
    private readonly inbox: InboxHandlers,
    private readonly federated: FederatedActors,
    private readonly actors: ActorsService,
    private readonly conversations: ConversationsService,
    private readonly accounts: E2eeAccounts,
    private readonly remote: RemoteE2ee,
    private readonly reactions: MessageReactionsService,
  ) {}

  /**
   * A person on another server writes to one here: a `ChatMessage` on
   * their server, theirs, as `buildChatMessage()` writes it, for one
   * person of this server other servers can see (or who hid their profile,
   * from a friend of theirs) who has turned messages on. Stored if the rules let it (`ConversationsService.receive()`), and
   * once however often it comes. The chat key it names is fetched from
   * their server when it is not here; a message whose key can't be had
   * yet stays, and its key is asked for again when a device asks for the
   * conversation's keys.
   */
  async created(ctx: InboxContext<void>, create: Create): Promise<boolean> {
    const actorUri = create.actorId;
    // Not theirs to send, whatever it is: said by what handles posts.
    if (
      !actorUri ||
      !create.objectId ||
      create.objectId.origin !== actorUri.origin
    )
      return false;
    const object = await objectOf(ctx, create);
    if (!(object instanceof ChatMessage)) return false;
    const ignore = (reason: string): true => {
      this.inbox.ignore(create, reason);
      return true;
    };
    if (
      object.id?.origin !== actorUri.origin ||
      object.attributionIds.length !== 1 ||
      object.attributionIds[0].href !== actorUri.href
    )
      return ignore('its object is not its actor’s');
    // Other software's chat messages too: nothing is exchanged with it.
    const content = readChatMessage(object);
    if (!content) return ignore('its object is no encrypted message');
    const recipient = await this.addressee(ctx, object);
    if (!recipient)
      return ignore('it is for no one person here who takes messages');

    const sender = await this.inbox.sender(
      create,
      await ctx.getDocumentLoader({ identifier: recipient.identifier }),
    );
    if (!sender) return true;
    // To a person who hid their profile, only from a friend of theirs, who
    // counts as signed in: known here already, by their friendship.
    if (recipient.hidden) {
      const known = await this.actors.findRemote(sender.input.uri);
      const seen =
        known &&
        (await this.federated.findById(recipient.actor.id, {
          friends: [known.id],
        }));
      if (!seen)
        return ignore('it is for no one person here who takes messages');
    }
    const from = await this.actors.upsertRemote(sender.input);
    const result = await this.conversations.receive({
      recipient: recipient.actor,
      sender: from,
      uri: object.id.href,
      clientId: content.clientId,
      keyId: content.keyId,
      ciphertext: content.ciphertext,
      attachments: content.attachments,
      retentionMinutes: content.retention,
      chatRetention: content.chatRetention,
    });
    if (result.outcome !== 'stored')
      return ignore(
        result.outcome === 'duplicate'
          ? 'its message is here already'
          : 'its message is not taken',
      );
    if (!(await this.conversations.key(content.keyId)))
      await this.fetchKey(
        result.conversation,
        recipient.actor,
        from,
        content.keyId,
      ).catch((error: unknown) => {
        // The message stays; its key is asked for again later.
        logFailure(this.logger, 'Fetching a chat key failed', error);
      });
    return true;
  }

  /**
   * The person on another server whom a person here asked to write to
   * accepted the request: their server's `Accept` names a message of the
   * conversation by its id. Only the other person of that conversation
   * may, and only a request sent to them.
   */
  async accepted(_ctx: InboxContext<void>, accept: Accept): Promise<boolean> {
    if (!accept.actorId || !accept.objectId) return false;
    const message = await this.conversations.byUri(accept.objectId.href);
    if (!message) return false;
    const actor = await this.actors.findRemote(accept.actorId.href);
    if (
      !actor ||
      !(await this.conversations.acceptedByOther(
        message.conversationId,
        actor.id,
      ))
    )
      this.inbox.ignore(accept, 'its object is no request to its actor');
    return true;
  }

  /**
   * Its sender takes back a message stored here, named by its id: its
   * ciphertext goes, and its files. Whatever happened between the two
   * since: as when both are of this server.
   */
  async deleted(_ctx: InboxContext<void>, activity: Delete): Promise<boolean> {
    if (!activity.actorId || !activity.objectId) return false;
    const sender = await this.actors.findRemote(activity.actorId.href);
    if (!sender) return false;
    const message = await this.conversations.byUri(activity.objectId.href);
    if (message?.senderActorId !== sender.id) return false;
    if (!(await this.conversations.removeRemote(message.uri, sender.id)))
      this.inbox.ignore(activity, 'its object is deleted already');
    return true;
  }

  /**
   * The other person of a conversation, on another server, reacted to a
   * message stored here: an `EmojiReact` of theirs, on their server, whose
   * object is the message and whose content is as
   * `buildMessageReaction()` writes it. Kept by the rules of
   * `MessageReactionsService.receive()`. An `EmojiReact` of anything
   * else (a post) goes on to what handles posts.
   */
  async reacted(_ctx: InboxContext<void>, react: EmojiReact): Promise<boolean> {
    if (!react.actorId || !react.objectId) return false;
    const message = await this.conversations.byUri(react.objectId.href);
    if (!message) return false;
    const ignore = (reason: string): true => {
      this.inbox.ignore(react, reason);
      return true;
    };
    if (!react.id || react.id.origin !== react.actorId.origin)
      return ignore('its id is not its actor’s');
    const content = readMessageReaction(react);
    if (!content) return ignore('it is no encrypted reaction');
    const reactor = await this.actors.findRemote(react.actorId.href);
    if (!reactor) return ignore('its actor is no one in a conversation here');
    const outcome = await this.reactions.receive({
      messageUri: message.uri,
      reactor,
      uri: react.id.href,
      publishedAt: react.published ? toDate(react.published) : null,
      keyId: content.keyId,
      ciphertext: content.ciphertext,
    });
    if (outcome !== 'stored') {
      ignore(
        outcome === 'stale'
          ? 'a newer reaction of theirs is here'
          : 'its reaction is not taken',
      );
      return true;
    }
    // Sealed under their device's chat key of now, which may be newer than
    // any message here names: fetched as a message's would be.
    if (!(await this.conversations.key(content.keyId))) {
      const conversation = await this.conversations.byId(
        message.conversationId,
      );
      const local =
        conversation &&
        (await this.actors.findById(otherOf(conversation, reactor.id)));
      if (conversation && local)
        await this.fetchKey(conversation, local, reactor, content.keyId).catch(
          (error: unknown) => {
            // The reaction stays; its key comes with a later message.
            logFailure(this.logger, 'Fetching a chat key failed', error);
          },
        );
    }
    return true;
  }

  /**
   * Reads the chat key `keyId`, which a message of `remote` names, from
   * their server, in the name of `local`, the person of this server in
   * the conversation, and keeps it: an envelope `remote` made for the two
   * of them. Before it, the record of the key version it is signed under,
   * unless that is here: a device checks the envelope against that record,
   * and is told of a key the moment it is stored, so a key is never here
   * without it. Whether the envelope is here now; false leaves the key one
   * that is missing, to be asked for again. Throws when their server can't
   * be reached.
   */
  async fetchKey(
    conversation: Conversation,
    local: Actor,
    remote: Actor,
    keyId: string,
  ): Promise<boolean> {
    const envelope = await this.remote.chatKey(local, remote, keyId);
    if (!envelope) return false;
    const version = envelope.creatorKeyVersion;
    if (!(await this.accounts.version(remote.id, version))) {
      const record = await this.remote.keyRecord(local, remote, version);
      if (!record) return false;
      await this.accounts.storeRemote(remote, record);
    }
    return this.conversations.storeRemoteKey(conversation, remote, envelope);
  }

  /**
   * The person here a message is for, if it is for them alone, other
   * servers can see them, and they have turned messages on.
   */
  private async addressee(
    ctx: InboxContext<void>,
    object: ChatMessage,
  ): Promise<FederatedActor | null> {
    const named = [
      ...object.toIds,
      ...object.ccIds,
      ...object.btoIds,
      ...object.bccIds,
      ...object.audienceIds,
    ];
    if (named.length !== 1) return null;
    const parsed = ctx.parseUri(named[0]);
    if (parsed?.type !== 'actor') return null;
    // Hidden from other servers or not: `created()` checks who writes.
    const local = await this.federated.find(parsed.identifier, {
      withHidden: true,
    });
    if (local?.actor.type !== 'person') return null;
    return (await this.accounts.current(local.actor.id)) ? local : null;
  }
}
