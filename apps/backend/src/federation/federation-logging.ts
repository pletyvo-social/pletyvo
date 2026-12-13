import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { FetchError } from '@fedify/fedify';
import { configureSync, type LogRecord } from '@logtape/logtape';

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
 * Fedify's warnings and errors (failed deliveries, refused signatures), in
 * the app's log. Only the message template is written, never the values put
 * into it: those are addresses and handles of people on other servers.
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
  else logger.warn(message);
}
