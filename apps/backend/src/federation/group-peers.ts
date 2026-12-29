import { Inject, Injectable } from '@nestjs/common';
import { getUserAgent, validatePublicUrl } from '@fedify/fedify';
import { z } from 'zod';
import { Clock } from '../common/clock.js';
import {
  FEDERATION_SETTINGS,
  type FederationSettings,
} from './federation.service.js';
import { SOFTWARE } from './software.js';

/** How long each of the two documents may take. */
const TIMEOUT_MS = 5_000;
/** The most of either document that is read: NodeInfo is small. */
const MAX_BYTES = 64 * 1024;
/** How long a yes is believed: a server rarely stops taking group members. */
const YES_TTL_MS = 60 * 60_000;
/** How long a no is believed: an upgraded server says yes soon. */
const NO_TTL_MS = 5 * 60_000;
/** How long silence is believed: not long, and never as a no. */
const UNKNOWN_TTL_MS = 30_000;
/** The most servers kept in mind; the oldest answer goes first. */
const MAX_KNOWN = 1000;
/** Statuses that say nothing yet: a timeout, too many requests, a server error (a restart, a proxy). */
const FOR_NOW = (status: number) =>
  status === 408 || status === 429 || status >= 500;

/** What a server is: one that takes group members, one that doesn't, or silent. */
export type PeerStatus = 'yes' | 'no' | 'unknown';
/** What a Pletyvo server announces in `metadata.pletyvo`. */
export type PeerCapability = 'groupMembers' | 'profiles' | 'groupChats';
/** What one NodeInfo read says, each as its version, 0 for none; a server that is not Pletyvo has none. */
type Capabilities = Record<PeerCapability, number>;
const NONE: Capabilities = { groupMembers: 0, profiles: 0, groupChats: 0 };
const USER_AGENT = getUserAgent({ software: `Pletyvo/${SOFTWARE.version}` });

/** `/.well-known/nodeinfo`: where the NodeInfo document is. */
const discoverySchema = z.object({
  links: z.array(z.object({ rel: z.string(), href: z.url() }).loose()),
});
const NODEINFO_SCHEMAS = [
  'http://nodeinfo.diaspora.software/ns/schema/2.1',
  'http://nodeinfo.diaspora.software/ns/schema/2.0',
];

/**
 * What NodeInfo says of a Pletyvo server: `metadata.pletyvo.groupMembers`
 * (it takes members of groups on other servers), `profiles` (it answers for
 * its people's profiles) and `groupChats` (its people take part in encrypted
 * group chats of other servers); each 1 for this version, later versions
 * count up.
 */
const pletyvoSchema = z.object({
  software: z.object({ name: z.literal(SOFTWARE.name) }),
  metadata: z.object({
    pletyvo: z.object({
      groupMembers: z.int().min(1).optional(),
      profiles: z.int().min(1).optional(),
      groupChats: z.int().min(1).optional(),
    }),
  }),
});

/** A server in mind: its answer, until when it is believed. */
interface Known {
  until: number;
  answer: Promise<Capabilities | 'unknown'>;
  /** The answer once it is in. */
  settled?: Capabilities | 'unknown';
}

/** What a server's answer says of `capability`. */
const statusOf = (
  answer: Capabilities | 'unknown',
  capability: PeerCapability,
): PeerStatus =>
  answer === 'unknown' ? 'unknown' : answer[capability] ? 'yes' : 'no';

/** A request that never reached the server, or got no answer in time. */
class Unreachable extends Error {
  constructor(readonly refused: boolean) {
    super('Unreachable');
  }
}

/**
 * Whether another server takes members of groups here, and lets its people
 * be members of groups elsewhere (docs/guide/federation.md): read from its
 * NodeInfo, and remembered a while. Groups invite only people of such
 * servers, and relay only to them.
 *
 * Read here rather than with Fedify's NodeInfo client, which never reaches
 * a private address, so two servers in development could not see each
 * other; with the care SignedFetch takes: https only, and no private
 * address, unless the federation settings allow them; no redirect; the
 * document on the server's own origin; within a time and a size limit.
 */
@Injectable()
export class GroupPeers {
  private readonly known = new Map<string, Known>();

  constructor(
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly clock: Clock,
  ) {}

  /** Whether the server at `host` (a name, with a port in development) takes group members. */
  async supports(
    host: string,
    capability: PeerCapability = 'groupMembers',
  ): Promise<boolean> {
    return (await this.status(host, capability)) === 'yes';
  }

  /**
   * What the server at `host` is: `yes`, it has `capability`; `no`, its
   * NodeInfo says otherwise (or it has none); `unknown`, it didn't answer,
   * or answered nothing yet (a server error, too many requests). Silence is
   * never remembered as a no.
   */
  async status(
    host: string,
    capability: PeerCapability = 'groupMembers',
  ): Promise<PeerStatus> {
    return statusOf(await this.lookup(host), capability);
  }

  /** The version of `capability` the server at `host` has; 0 for none, and while it is silent. */
  async level(
    host: string,
    capability: PeerCapability = 'groupMembers',
  ): Promise<number> {
    const answer = await this.lookup(host);
    return answer === 'unknown' ? 0 : answer[capability];
  }

  /**
   * What `status()` says of the server at `host` when its answer is in
   * mind now; null when it isn't, and then it is asked in the background,
   * for the next time. Never waits: for what a page shows without waiting
   * for another server (counts and likes, RemoteGroupsService.states()).
   */
  cached(
    host: string,
    capability: PeerCapability = 'groupMembers',
  ): PeerStatus | null {
    const known = this.known.get(host.toLowerCase());
    if (known?.settled && this.clock.now() < known.until)
      return statusOf(known.settled, capability);
    // Shared with a lookup already running; never throws (`ask()`).
    void this.lookup(host);
    return null;
  }

  private lookup(host: string): Promise<Capabilities | 'unknown'> {
    const key = host.toLowerCase();
    const known = this.known.get(key);
    if (known && this.clock.now() < known.until) return known.answer;
    // Kept while it runs, so questions at once share one lookup; its
    // lifetime is set once the answer is in.
    const entry: Known = { until: Infinity, answer: this.ask(key) };
    this.known.delete(key);
    this.known.set(key, entry);
    // The oldest answers go once too many servers are in mind.
    while (this.known.size > MAX_KNOWN) {
      const oldest = this.known.keys().next().value!;
      this.known.delete(oldest);
    }
    void entry.answer.then((answer) => {
      entry.settled = answer;
      entry.until =
        this.clock.now() +
        (answer === 'unknown'
          ? UNKNOWN_TTL_MS
          : answer.groupMembers || answer.profiles || answer.groupChats
            ? YES_TTL_MS
            : NO_TTL_MS);
    });
    return entry.answer;
  }

  /** How many servers are in mind now (tests). */
  remembered(): number {
    return this.known.size;
  }

  private async ask(host: string): Promise<Capabilities | 'unknown'> {
    const plain = this.settings.allowInsecure && this.settings.httpLookup;
    for (const scheme of plain ? ['https', 'http'] : ['https']) {
      try {
        return await this.read(`${scheme}://${host}`);
      } catch (error) {
        // Refused (no TLS there, in development): plain http next, when allowed.
        if (!(error instanceof Unreachable)) return NONE;
        if (!error.refused) return 'unknown';
      }
    }
    return 'unknown';
  }

  /** What `origin`'s NodeInfo says it does. */
  private async read(origin: string): Promise<Capabilities> {
    const discovery = discoverySchema.safeParse(
      await this.json(new URL('/.well-known/nodeinfo', origin)),
    );
    if (!discovery.success) return NONE;
    const link = discovery.data.links.find((l) =>
      NODEINFO_SCHEMAS.includes(l.rel),
    );
    const href = link && new URL(link.href);
    if (!href || href.origin !== new URL(origin).origin) return NONE;
    const info = pletyvoSchema.safeParse(await this.json(href));
    if (!info.success) return NONE;
    const { groupMembers, profiles, groupChats } = info.data.metadata.pletyvo;
    return {
      groupMembers: groupMembers ?? 0,
      profiles: profiles ?? 0,
      groupChats: groupChats ?? 0,
    };
  }

  /**
   * The JSON at `url`, or null for anything but a small 200 of JSON. An
   * answer that says nothing yet (`FOR_NOW`), or one that breaks off, is
   * silence: Unreachable.
   */
  private async json(url: URL): Promise<unknown> {
    if (url.protocol === 'http:' && !this.settings.allowInsecure) return null;
    if (!this.settings.allowPrivateAddress) {
      try {
        await validatePublicUrl(url.href);
      } catch {
        return null;
      }
    }
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new Unreachable(
        !(error instanceof Error && error.name === 'TimeoutError'),
      );
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      if (FOR_NOW(response.status)) throw new Unreachable(false);
      return null;
    }
    const chunks: Uint8Array[] = [];
    try {
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > MAX_BYTES) return null;
        chunks.push(chunk);
      }
    } catch {
      // Broken off, or too slow: silence, as a server that never answered.
      throw new Unreachable(false);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return null;
    }
  }
}
