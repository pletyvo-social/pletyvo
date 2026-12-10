import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { configureSync, type LogRecord } from '@logtape/logtape';

const logger = new Logger('Fedify');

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
