import type { Logger } from '@nestjs/common';
import type { Recipient } from '@fedify/vocab';

const isHttps = (url: URL | null | undefined) => url?.protocol === 'https:';

/**
 * The recipients an activity may be sent to: every send to another server
 * goes through here. Unless `allowInsecure` (development), one whose inbox
 * isn't https is left out, and a shared inbox that isn't https is dropped
 * from the rest. Rows stored before toRemoteActor() refused plain http may
 * still hold such addresses, and what a server is sent (friends-only posts,
 * friend request messages) must not travel unencrypted. What is left out is
 * logged as a count: addresses would name people on other servers.
 */
export function secureRecipients(
  recipients: Recipient[],
  allowInsecure: boolean,
  logger: Logger,
): Recipient[] {
  if (allowInsecure) return recipients;
  const kept: Recipient[] = [];
  for (const recipient of recipients) {
    if (!isHttps(recipient.inboxId)) continue;
    const sharedInbox = recipient.endpoints?.sharedInbox;
    kept.push({
      id: recipient.id,
      inboxId: recipient.inboxId,
      endpoints: { sharedInbox: isHttps(sharedInbox) ? sharedInbox! : null },
    });
  }
  const left = recipients.length - kept.length;
  if (left > 0)
    logger.warn(`Skipped ${left} recipient(s) whose inbox is not https`);
  return kept;
}
