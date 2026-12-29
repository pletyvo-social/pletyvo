/**
 * For SQL that joins `group_chat_members m` with `group_chat_messages g`:
 * what the member sees of the chat at `$2`, from when they joined on.
 */
export const VISIBLE_IN_GROUP = `g.chat_id = m.chat_id AND m.state = 'member'
  AND (m.joined_after IS NULL OR g.id > m.joined_after)
  AND (g.expires_at IS NULL OR g.expires_at > $2)`;

/** Of that, other people's messages the member has not read. */
export const UNREAD_IN_GROUP = `${VISIBLE_IN_GROUP}
  AND g.kind = 'message' AND g.deleted_at IS NULL AND g.sender_id <> m.actor_id
  AND (m.last_read_message_id IS NULL OR g.id > m.last_read_message_id)`;
