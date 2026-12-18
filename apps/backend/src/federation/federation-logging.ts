import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { FetchError } from '@fedify/fedify';
import { configureSync, type LogRecord } from '@logtape/logtape';
import { z } from 'zod';

const logger = new Logger('Fedify');

/**
 * Logs that `what` failed with `error`: its kind (`FetchError`,
 * `TimeoutError`, ...), the HTTP status of a fetch that failed, and where it
 * was thrown. Never its message: Fedify's FetchError puts the address it
 * fetched there (twice for an HTTP failure), which names a person or a post
 * on another server, and other errors may quote what a server sent.
 */
export function logFailure(target: Logger, what: string, error: unknown): void {
  if (!(error instanceof Error)) {
    target.error(`${what}: ${failureKind(error)}`);
    return;
  }
  // The stack's frames alone, after the message it starts with, which may
  // have lines of its own. A stack that starts otherwise isn't logged.
  const header = error.message ? `${error.name}: ${error.message}` : error.name;
  const stack = error.stack ?? '';
  const frames = stack.startsWith(header)
    ? stack
        .slice(header.length)
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
    : [];
  target.error(
    `${what}: ${failureKind(error)}`,
    frames.length > 0 ? [error.name, ...frames].join('\n') : undefined,
  );
}

/**
 * What `error` is, as logFailure() logs it: its kind, and the HTTP status of
 * a fetch that failed (`FetchError, HTTP 503`); `unknown` for what isn't an
 * Error. Never its message.
 */
export function failureKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const status =
    error instanceof FetchError ? error.response?.status : undefined;
  return `${error.name}${status ? `, HTTP ${status}` : ''}`;
}

/**
 * An activity's type as the log shows it: a plain word such as `Create`,
 * read from what Fedify logged with it; nothing another server could put
 * a line break or an address in.
 */
const activityType = z.object({
  activity: z.object({ type: z.string().regex(/^[A-Za-z]{1,40}$/) }),
});

/** Which try of a delivery it was: 0 for the first, then each retry. */
const deliveryAttempt = z.object({ attempt: z.number().int().min(1) });

function typeOf(properties: unknown): string {
  const parsed = activityType.safeParse(properties);
  return parsed.success ? parsed.data.activity.type : 'an activity';
}

/**
 * Fedify's records of the work its queue finished, written at `log` in the
 * app's own words: the activity's type, and the retry a delivery took. Never
 * the values Fedify put in them, which name people and posts on other
 * servers. Its other `info` records are dropped.
 */
const DONE = new Map<string, (properties: unknown) => string>([
  [
    'Successfully sent activity {activityId} to {inbox}.',
    (properties) => {
      const retry = deliveryAttempt.safeParse(properties);
      return `Delivered ${typeOf(properties)} to another server${
        retry.success ? ` (retry ${retry.data.attempt})` : ''
      }`;
    },
  ],
  [
    'Activity {activityId} has been processed.',
    (properties) => `Processed ${typeOf(properties)} from another server`,
  ],
]);

/**
 * Fedify's warnings and errors (failed deliveries, refused signatures), in
 * the app's log, and a line for each activity its queue delivered or
 * processed (DONE). Only the message template is written, never the values
 * put into it: those are addresses and handles of people on other servers.
 * LogTape is global to the process, so this replaces whatever was set.
 */
export function configureFederationLogging(): void {
  configureSync({
    reset: true,
    // Fedify scopes its log context to each request with it.
    contextLocalStorage: new AsyncLocalStorage(),
    sinks: { nest: writeToNest },
    loggers: [
      { category: 'fedify', sinks: ['nest'], lowestLevel: 'warning' },
      // The queue's work done: each delivery to another server, and each
      // activity received from one and processed (DONE).
      ...(['outbox', 'inbox'] as const).map((queue) => ({
        category: ['fedify', 'federation', queue],
        sinks: ['nest'],
        parentSinks: 'override' as const,
        lowestLevel: 'info' as const,
      })),
      // Every 4xx answer is a warning there; with its values left out it
      // says nothing, so only its errors are kept.
      {
        category: ['fedify', 'federation', 'http'],
        sinks: ['nest'],
        parentSinks: 'override',
        lowestLevel: 'error',
      },
      // LogTape's notes about itself; quiet unless something is wrong.
      {
        category: ['logtape', 'meta'],
        sinks: ['nest'],
        lowestLevel: 'warning',
      },
    ],
  });
}

function writeToNest(record: LogRecord): void {
  const template =
    typeof record.rawMessage === 'string'
      ? record.rawMessage
      : record.rawMessage.join('{}');
  const message = `${record.category.join('.')}: ${template}`;
  if (record.level === 'error' || record.level === 'fatal')
    logger.error(message);
  else if (record.level === 'warning') logger.warn(message);
  else {
    const done = DONE.get(template);
    if (done) logger.log(done(record.properties));
  }
}
