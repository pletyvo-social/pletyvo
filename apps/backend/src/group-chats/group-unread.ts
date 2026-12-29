/**
 * For SQL that joins `group_chat_members m` with `group_chat_messages g`:
 * what the member sees of the chat at `$2`, from when they joined on.
 */
export const VISIBLE_IN_GROUP = `g.chat_id = m.chat_id AND m.state = 'member'
  AND (m.joined_after IS NULL OR g.id > m.joined_after)
  AND (g.expires_at IS NULL OR g.expires_at > $2)`;

/**
 * For SQL that joins `group_chat_members m` with `group_chats c`: an
 * invitation that waits, and not from someone the person blocked.
 */
export const INVITED_TO_GROUP = `c.id = m.chat_id AND m.state = 'invited'
  AND NOT EXISTS (SELECT 1 FROM blocks b
    WHERE b.blocker_actor_id = m.actor_id AND b.blocked_actor_id = c.owner_id)`;

/** Of what the member sees, other people's messages they have not read. */
export const UNREAD_IN_GROUP = `${VISIBLE_IN_GROUP}
  AND g.kind = 'message' AND g.deleted_at IS NULL AND g.sender_id <> m.actor_id
  AND (m.last_read_message_id IS NULL OR g.id > m.last_read_message_id)`;

/** `remote_group_chats r`: an invitation of another server that waits, and not from someone the person blocked. */
export const INVITED_ELSEWHERE = `r.standing->>'state' = 'invited'
  AND NOT EXISTS (SELECT 1 FROM blocks b
    WHERE b.blocker_actor_id = r.actor_id AND b.blocked_actor_id = r.owner_id)`;

/** `remote_group_chats r`: a chat of another server with something to read, not muted. */
export const UNREAD_ELSEWHERE = `r.standing->>'state' = 'member'
  AND NOT (r.standing->>'muted')::boolean AND (r.standing->>'unreadCount')::int > 0`;
