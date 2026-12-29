import { Injectable, Logger } from '@nestjs/common';
import type { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import {
  FILE_MAGIC_HEX,
  MAX_ENVELOPE_JSON_BYTES,
  MAX_MESSAGE_CIPHERTEXT_BYTES,
} from '../e2ee/e2ee-sizes.js';
import {
  type AccountRecordInput,
  accountRecordSchema,
  type EnvelopeInput,
  envelopeSchema,
} from '../e2ee/e2ee.schemas.js';
import {
  type CatchUpPage,
  catchUpPageSchema,
} from './e2ee-federation.schemas.js';
import { failureKind } from './federation-logging.js';
import { serverUnreachable } from './remote-actors.js';
import { SignedFetch } from './signed-fetch.js';

const JSON_TYPE = 'application/json';
const FILE_MAGIC = Buffer.from(FILE_MAGIC_HEX, 'hex');

// The most of an answer that is read. Keys, signatures and ciphertexts are
// base64url there, a third longer than their bytes.
/** A key record: under 7 KiB of keys and a signature, and an actor URI. */
const RECORD_MAX_BYTES = 16 * 1024;
/** An envelope, with room for how another server may space its JSON. */
const ENVELOPE_MAX_BYTES = 2 * MAX_ENVELOPE_JSON_BYTES;
/** One message of a page: its ciphertext, its address, its ids and files. */
const ITEM_MAX_BYTES = Math.ceil((MAX_MESSAGE_CIPHERTEXT_BYTES * 4) / 3) + 4096;

/**
 * How long an answer of up to `maxBytes` may take, body included: 5 s to
 * begin, and what that many bytes take at 2 Mbit/s (250 bytes a
 * millisecond). The largest file gets 110 s, a key record about 5 s.
 */
const timeFor = (maxBytes: number) => 5_000 + Math.ceil(maxBytes / 250);

/**
 * What this server asks another Pletyvo server for encrypted messages, in
 * the name of a person of this one (`as`, who signs the request): the
 * other side of `E2eeFederation`, at the addresses docs/urls.md fixes on
 * the server the other person's actor is on.
 *
 * Every method answers `null` when that server says there is no such
 * thing for who asks (404: software that is not Pletyvo, a block, nothing
 * there), and when what it answers is not what was asked for: each answer
 * is read with the schema the client API reads the same thing with. A
 * server that fails, or cannot be reached, is a 502 (`SERVER_UNREACHABLE`).
 */
@Injectable()
export class RemoteE2ee {
  private readonly logger = new Logger('Federation');

  constructor(private readonly fetch: SignedFetch) {}

  /**
   * The public key record of `of`: their current one, or the one of
   * `version`. A record that names someone else is not theirs.
   */
  async keyRecord(
    as: Actor,
    of: Actor,
    version?: number,
  ): Promise<AccountRecordInput | null> {
    const url = named(of, 'keys');
    if (!url) return null;
    if (version !== undefined) url.searchParams.set('version', `${version}`);
    const record = await this.json(
      as,
      url,
      accountRecordSchema,
      RECORD_MAX_BYTES,
    );
    return record?.actor === of.uri &&
      (version === undefined || record.keyVersion === version)
      ? record
      : null;
  }

  /** The envelope of the chat key `keyId`, which a message of `from` names. */
  async chatKey(
    as: Actor,
    from: Actor,
    keyId: string,
  ): Promise<EnvelopeInput | null> {
    const envelope = await this.json(
      as,
      at(from, `/e2ee/chat-keys/${keyId}`),
      envelopeSchema,
      ENVELOPE_MAX_BYTES,
    );
    return envelope?.keyId === keyId ? envelope : null;
  }

  /**
   * A page of what `from` sent `as`, oldest first, after the cursor
   * `after` (from the start without one).
   */
  async sentTo(
    as: Actor,
    from: Actor,
    after: string | null,
    limit: number,
  ): Promise<CatchUpPage | null> {
    const url = named(from, 'outbox');
    if (!url) return null;
    url.searchParams.set('limit', `${limit}`);
    if (after !== null) url.searchParams.set('after', after);
    return this.json(as, url, catchUpPageSchema, limit * ITEM_MAX_BYTES + 1024);
  }

  /**
   * The encrypted file a message of `from` names by `remoteId`, if it is
   * the `size` the message said, and an encrypted file at all.
   */
  file(
    as: Actor,
    from: Actor,
    remoteId: string,
    size: number,
  ): Promise<Buffer | null> {
    return this.encrypted(as, at(from, `/e2ee/files/${remoteId}`), size);
  }

  /** The same for a file of a group chat, from its owner's server. */
  groupFile(
    as: Actor,
    owner: Actor,
    chatId: string,
    fileId: string,
    size: number,
  ): Promise<Buffer | null> {
    return this.encrypted(
      as,
      at(
        owner,
        `/group-chats-api/chats/${chatId}/attachments/${fileId}/content`,
      ),
      size,
    );
  }

  private async encrypted(
    as: Actor,
    url: URL,
    size: number,
  ): Promise<Buffer | null> {
    const body = await this.ask(as, url, 'application/octet-stream', size);
    return body?.length === size &&
      body.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)
      ? body
      : null;
  }

  private async json<Schema extends z.ZodType>(
    as: Actor,
    url: URL,
    schema: Schema,
    maxBytes: number,
  ): Promise<z.output<Schema> | null> {
    const body = await this.ask(as, url, JSON_TYPE, maxBytes);
    if (!body) return null;
    let value: unknown;
    try {
      value = JSON.parse(body.toString('utf8'));
    } catch {
      return null;
    }
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }

  /** The body `url` answers `as` with; `null` when it has no such thing. */
  private async ask(
    as: Actor,
    url: URL,
    accept: string,
    maxBytes: number,
  ): Promise<Buffer | null> {
    let answer: { status: number; body: Buffer };
    try {
      answer = await this.fetch.get(as, url, {
        accept,
        maxBytes,
        timeoutMs: timeFor(maxBytes),
      });
    } catch (error) {
      // The kind only: an error's message may hold the address asked.
      this.logger.debug(`Asking another server failed: ${failureKind(error)}`);
      throw serverUnreachable();
    }
    if (answer.status === 200) return answer.body;
    if (answer.status === 404) return null;
    this.logger.debug(`Another server answered HTTP ${answer.status}`);
    throw serverUnreachable();
  }
}

/** `path` on the server `actor` is on: where its actors' ids start. */
function at(actor: Actor, path: string): URL {
  return new URL(path, new URL(actor.uri).origin);
}

/** The address of `what` of a person, which goes by their name there. */
function named(actor: Actor, what: 'keys' | 'outbox'): URL | null {
  return actor.username
    ? at(actor, `/e2ee/${what}/${encodeURIComponent(actor.username)}`)
    : null;
}
