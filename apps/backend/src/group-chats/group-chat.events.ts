/**
 * Emitted (`@nestjs/event-emitter`) once a change to a group chat is
 * committed: one event for everyone of this server to tell (`actorIds`),
 * whose open tabs hear of it (src/notifications). Ids only.
 */
export const GROUP_CHAT_TOLD = 'group-chat.told';

/** Someone to push to: a member who has not muted the chat, or someone invited. */
export interface GroupPushTarget {
  actorId: string;
  /**
   * The member's setting when it was written. A mute in between gives it
   * another id, and a push that waits in the queue is dropped.
   */
  preferenceId: string;
}

export type GroupChatNotice = { chatId: string; actorIds: string[] } & (
  | {
      /** Its members, name or the person's own settings: read it again. */
      what: 'changed';
    }
  | {
      what: 'message';
      messageId: string;
      /** Null: someone of another server who can't be read. */
      senderActorId: string | null;
      push: GroupPushTarget[];
    }
  | {
      /** The owner invited someone, who is pushed to. */
      what: 'invited';
      senderActorId: string;
      push: GroupPushTarget[];
    }
  | {
      /** The sender deleted it, or the reactions to it changed: read it again. */
      what: 'deleted' | 'reacted';
      messageId: string;
    }
  | { what: 'key'; keyId: string }
  | {
      /** The person read up to a message, on one of their devices. */
      what: 'read';
      upTo: string;
    }
);
