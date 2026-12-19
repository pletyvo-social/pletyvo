import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../common/clock.js';
import {
  FEDERATION_SETTINGS,
  FederationService,
  type FederationSettings,
} from './federation.service.js';
import { SOFTWARE } from './software.js';

/** How long another server has to answer for its NodeInfo. */
const LOOKUP_TIMEOUT_MS = 5_000;
/** How long a yes is believed: a server rarely stops taking group members. */
const YES_TTL_MS = 60 * 60_000;
/** How long a no (or no answer) is believed: an upgraded server says yes soon. */
const NO_TTL_MS = 5 * 60_000;

/**
 * What NodeInfo says of a server that takes members of groups on other
 * servers: Pletyvo, with `metadata.pletyvo.groupMembers` (1 for this
 * version of it; later versions count up).
 */
const groupMembersSchema = z.object({
  software: z.object({ name: z.literal(SOFTWARE.name) }),
  metadata: z.object({
    pletyvo: z.object({ groupMembers: z.int().min(1) }),
  }),
});

/**
 * Whether another server takes members of groups here, and lets its people
 * be members of groups elsewhere (docs/guide/federation.md): read from its
 * NodeInfo, and remembered a while. Groups invite only people of such
 * servers, and relay only to them.
 */
@Injectable()
export class GroupPeers {
  private readonly known = new Map<
    string,
    { until: number; answer: Promise<boolean> }
  >();

  constructor(
    private readonly federation: FederationService,
    @Inject(FEDERATION_SETTINGS) private readonly settings: FederationSettings,
    private readonly clock: Clock,
  ) {}

  /** Whether the server at `host` (a name, with a port in development) takes group members. */
  supports(host: string): Promise<boolean> {
    const key = host.toLowerCase();
    const now = this.clock.now();
    const known = this.known.get(key);
    if (known && now < known.until) return known.answer;
    // Kept while it runs, so questions at once share one lookup; its
    // lifetime is set once the answer is in.
    const entry = { until: Infinity, answer: this.ask(key) };
    this.known.set(key, entry);
    void entry.answer.then((yes) => {
      entry.until = this.clock.now() + (yes ? YES_TTL_MS : NO_TTL_MS);
    });
    return entry.answer;
  }

  private async ask(host: string): Promise<boolean> {
    const info =
      (await this.nodeInfo(`https://${host}/`)) ??
      (this.settings.httpLookup
        ? await this.nodeInfo(`http://${host}/`)
        : undefined);
    return groupMembersSchema.safeParse(info).success;
  }

  private nodeInfo(url: string): Promise<unknown> {
    return this.federation
      .context()
      .lookupNodeInfo(url, { timeout: LOOKUP_TIMEOUT_MS })
      .catch(() => undefined);
  }
}
