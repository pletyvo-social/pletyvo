import type { RequestHandler } from 'express';
import type { FederationBlocks } from './federation-blocks.service.js';
import { signatureKeyHosts } from './signature-key-hosts.js';

/**
 * Refuses (403, no body) a request signed with a key of a blocked server,
 * before anything else reads it: Fedify would fetch that key from the
 * blocked server to check the signature. Mounted ahead of Fedify and Nest
 * (configureApp), so it covers inboxes, signed fetches and the API between
 * Pletyvo servers alike. Unsigned requests carry no server, and go on.
 * One that names more keys than any signer uses is refused (400) before
 * any is checked. When the check itself fails, 503: the other server tries again later.
 */
export function blockedSignersMiddleware(
  blocks: FederationBlocks,
): RequestHandler {
  return (req, res, next) => {
    const hosts = signatureKeyHosts(req.headers);
    if (hosts === null) return void res.status(400).end();
    if (hosts.length === 0) return next();
    Promise.all(hosts.map((host) => blocks.isBlocked(host))).then(
      (answers) =>
        answers.some(Boolean) ? void res.status(403).end() : next(),
      () => void res.status(503).end(),
    );
  };
}
