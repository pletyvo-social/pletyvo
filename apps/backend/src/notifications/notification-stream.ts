import {
  type BeforeApplicationShutdown,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.schema.js';

/**
 * What one person's open tabs hear, through Redis so every instance of the
 * backend hears it: a new notification (by id; the instance holding the
 * stream renders it), notifications read or dismissed in another tab, and
 * what changed in their encrypted conversations (ids only: the tab asks the
 * API for the rows, which only their keys open).
 */
const streamEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('notification'), id: z.uuid() }),
  z.object({
    event: z.literal('read'),
    id: z.uuid().optional(),
    upTo: z.uuid().optional(),
  }),
  // A line dismissed in another tab: its group, up to `id`, is gone.
  z.object({ event: z.literal('dismissed'), id: z.uuid() }),
  // Notifications were taken back (a request withdrawn, a post deleted).
  z.object({ event: z.literal('removed') }),
  // A message in a conversation of theirs: someone's to them, or their own
  // from another tab.
  z.object({
    event: z.literal('message'),
    conversationId: z.uuid(),
    messageId: z.uuid(),
  }),
  z.object({
    event: z.literal('message_deleted'),
    conversationId: z.uuid(),
    messageId: z.uuid(),
  }),
  // Someone reacted to a message, changed or took back their reaction:
  // the tab reads that message's reactions again.
  z.object({
    event: z.literal('message_reaction'),
    conversationId: z.uuid(),
    messageId: z.uuid(),
  }),
  // The conversation has one more chat key: later messages may be under it.
  z.object({
    event: z.literal('chat_key'),
    conversationId: z.uuid(),
    keyId: z.uuid(),
  }),
  // A group chat's members or name changed, or their own settings in it.
  z.object({ event: z.literal('group_chat'), conversationId: z.uuid() }),
  // Someone who needs their consent wrote to them for the first time.
  z.object({ event: z.literal('chat_request'), conversationId: z.uuid() }),
  // A request, theirs or to them, is a chat now.
  z.object({ event: z.literal('chat_accepted'), conversationId: z.uuid() }),
  // Another tab read the conversation up to `upTo`.
  z.object({
    event: z.literal('messages_read'),
    conversationId: z.uuid(),
    upTo: z.uuid(),
  }),
  // The person was blocked or banned: their streams from sign-ins before
  // `generation` end, on every instance (all of them, from an instance of
  // an older release, which sends none). Never sent to the client.
  z.object({
    event: z.literal('ended'),
    generation: z.number().int().nonnegative().optional(),
  }),
]);
export type StreamEvent = z.infer<typeof streamEventSchema>;

/** The sign-in a stream belongs to. */
export interface StreamSession {
  /** The account's session generation its access token was issued under. */
  generation: number;
  /** Whether that sign-in still holds: no block or ban ended it since. */
  stillValid: () => Promise<boolean>;
}

/** A comment line this often keeps proxies from closing a quiet stream. */
const HEARTBEAT_MS = 25_000;

/** One Server-Sent Events message. */
export function sseMessage(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Live notifications: `publish()` after a change, `open()` for a person's
 * Server-Sent Events stream. One Redis connection publishes, one listens to
 * the channels of the people with a stream open on this instance.
 */
@Injectable()
export class NotificationStream
  implements BeforeApplicationShutdown, OnModuleDestroy
{
  private readonly logger = new Logger('Notifications');
  private readonly prefix: string;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  /** Who listens on each channel of this instance. */
  private readonly listeners = new Map<
    string,
    Set<(event: StreamEvent) => void>
  >();
  /**
   * Each channel's subscription in Redis, done or under way: every stream
   * on the channel waits for it, and all of them end if it fails.
   */
  private readonly subscriptions = new Map<string, Promise<void>>();
  /**
   * Ends each open stream: at shutdown, the server waits for none; when the
   * subscriber's connection drops, the clients connect again.
   */
  private readonly open = new Set<() => void>();

  constructor(
    config: ConfigService<Env, true>,
    private readonly clock: Clock,
  ) {
    const url = config.get('REDIS_URL', { infer: true });
    this.prefix = config.get('REDIS_PREFIX', { infer: true });
    // ioredis reconnects by itself (and subscribes again); without a
    // listener, each failed attempt would be an unhandled 'error' event.
    const connect = () =>
      new Redis(url, { lazyConnect: true }).on('error', (error: Error) =>
        this.logger.warn(`Redis: ${error.message}`),
      );
    this.publisher = connect();
    this.subscriber = connect();
    this.subscriber.on('message', (channel: string, message: string) =>
      this.deliver(channel, message),
    );
    // The connection dropped: what is published until ioredis subscribes
    // again is lost, yet the streams would look live (their heartbeats go
    // on). Ending them lets go of their channels; the clients connect again
    // (backing off while Redis is down), subscribe anew and ask for what
    // they missed.
    this.subscriber.on('close', () => this.endStreams());
  }

  /**
   * Tells the person's open tabs. Never throws: a stream is a convenience.
   * Nor does it wait for Redis: while Redis is down, ioredis holds the
   * command through its reconnection attempts (over a minute), and the read
   * or the dismissal that published it is done already. Held commands go out
   * in order once Redis is back, or fail (logged) when ioredis gives up.
   */
  async publish(userId: string, event: StreamEvent): Promise<void> {
    this.publisher
      .publish(this.channel(userId), JSON.stringify(event))
      .catch((error: unknown) =>
        this.logger.warn(
          `Publishing a notification event failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /**
   * Ends the person's open streams of sign-ins before `generation` (they
   * were blocked or banned, and an access token may still be good for
   * minutes): this instance's at once, the others' through Redis. Unlike
   * `publish()`, it waits for Redis and fails if Redis does not take it: the
   * administrator's action then fails, and repeating it sends this again.
   */
  async endFor(userId: string, generation: number): Promise<void> {
    const event: StreamEvent = { event: 'ended', generation };
    const channel = this.channel(userId);
    this.dispatch(channel, event);
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  /**
   * The person's stream until `endsAt` (their access token's expiry: the
   * client then signs the next one with a fresh token), or until a block or
   * a ban ends its `session`. `render` turns each event into a message; null
   * sends nothing. A comment every 25 seconds keeps it open through proxies.
   */
  stream(
    userId: string,
    endsAt: number,
    render: (event: StreamEvent) => Promise<string | null>,
    session: StreamSession,
  ): ReadableStream<string> {
    let ended = false;
    let cleanup = () => {};
    return new ReadableStream<string>({
      start: async (controller) => {
        const send = (chunk: string) => {
          if (!ended) controller.enqueue(chunk);
        };
        // In order, even when one takes longer to render than the next.
        let queue = Promise.resolve();
        const listener = (event: StreamEvent) => {
          if (event.event === 'ended') {
            // A sign-in after the lift keeps its stream.
            if (
              event.generation === undefined ||
              session.generation < event.generation
            )
              end();
            return;
          }
          queue = queue
            .then(async () => {
              const message = await render(event);
              if (message) send(message);
            })
            .catch((error: unknown) =>
              this.logger.error(
                'Sending a notification event failed',
                error instanceof Error ? error.stack : String(error),
              ),
            );
        };
        const end = () => {
          if (ended) return;
          cleanup();
          ended = true;
          controller.close();
        };
        let heartbeat: NodeJS.Timeout | undefined;
        const expiry = setTimeout(end, Math.max(0, endsAt - this.clock.now()));
        cleanup = () => {
          clearInterval(heartbeat);
          clearTimeout(expiry);
          this.open.delete(end);
          void this.unlisten(userId, listener);
        };
        this.open.add(end);
        try {
          await this.listen(userId, listener);
        } catch (error) {
          // Redis refused: the stream ends, the client tries again later.
          this.logger.warn(
            `Listening for notifications failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          end();
          return;
        }
        // Expired, shut down or left by the client while subscribing.
        if (ended) return;
        // A block or a ban since the stream's authentication published its
        // `ended` before anyone here listened: asked now, after subscribing,
        // one of the two sees it.
        const valid = await session.stillValid().catch((error: unknown) => {
          this.logger.warn(
            `Checking a stream's sign-in failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        });
        if (!valid) {
          end();
          return;
        }
        if (ended) return;
        // The first bytes send the headers: the client knows it's connected
        // and asks for what came meanwhile. Only once subscribed, so that
        // nothing published after that question is missed.
        send(': connected\n\n');
        heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
      },
      cancel: () => {
        ended = true;
        cleanup();
      },
    });
  }

  beforeApplicationShutdown(): void {
    this.endStreams();
  }

  async onModuleDestroy(): Promise<void> {
    this.publisher.disconnect();
    this.subscriber.disconnect();
  }

  private endStreams(): void {
    for (const end of this.open) end();
  }

  private channel(userId: string): string {
    return `${this.prefix}notifications:${userId}`;
  }

  private async listen(
    userId: string,
    listener: (event: StreamEvent) => void,
  ): Promise<void> {
    const channel = this.channel(userId);
    const listeners = this.listeners.get(channel) ?? new Set();
    listeners.add(listener);
    this.listeners.set(channel, listeners);
    let subscribed = this.subscriptions.get(channel);
    if (!subscribed) {
      subscribed = this.subscriber.subscribe(channel).then(() => undefined);
      this.subscriptions.set(channel, subscribed);
      // Failed: the next stream on the channel subscribes again.
      const failed = subscribed;
      failed.catch(() => {
        if (this.subscriptions.get(channel) === failed)
          this.subscriptions.delete(channel);
      });
    }
    await subscribed;
  }

  private async unlisten(
    userId: string,
    listener: (event: StreamEvent) => void,
  ): Promise<void> {
    const channel = this.channel(userId);
    const listeners = this.listeners.get(channel);
    if (!listeners) return;
    listeners.delete(listener);
    if (listeners.size > 0) return;
    this.listeners.delete(channel);
    this.subscriptions.delete(channel);
    await this.subscriber.unsubscribe(channel).catch(() => undefined);
  }

  private deliver(channel: string, message: string): void {
    if (!this.listeners.has(channel)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    const event = streamEventSchema.safeParse(parsed);
    if (event.success) this.dispatch(channel, event.data);
  }

  private dispatch(channel: string, event: StreamEvent): void {
    // A listener that ends its stream leaves the set: a Set's iteration
    // goes on safely past an entry deleted at it.
    for (const listener of this.listeners.get(channel) ?? []) listener(event);
  }
}
