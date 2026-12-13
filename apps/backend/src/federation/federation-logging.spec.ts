import { Logger } from '@nestjs/common';
import { FetchError } from '@fedify/fedify';
import { logFailure } from './federation-logging.js';
import { InboxHandlers } from './inbox.handlers.js';

const url = 'https://remote.example/users/someone/statuses/1';

/** A FetchError as Fedify throws it for an HTTP failure: its URL twice in its message. */
const httpFailure = () =>
  new FetchError(url, `HTTP 503: ${url}`, new Response(null, { status: 503 }));

/** Every Logger.error call from now on, its arguments as one text. */
const errorLines = () => {
  const error = vi
    .spyOn(Logger.prototype, 'error')
    .mockImplementation(() => {});
  return () => error.mock.calls.map((call) => call.join('\n'));
};

describe('logFailure', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a failed fetch by its kind, its HTTP status and where it was thrown, never its URL', () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    logFailure(
      new Logger('Federation'),
      'Sending a Like failed',
      httpFailure(),
    );

    expect(error).toHaveBeenCalledTimes(1);
    const [message, stack] = error.mock.calls[0] as [string, string];
    expect(message).toBe('Sending a Like failed: FetchError, HTTP 503');
    expect(stack).toMatch(/^FetchError\n\s+at .+:\d+:\d+/);
    expect(`${message}\n${stack}`).not.toContain('remote.example');
  });

  it('leaves out the message of any error, which may quote another server', () => {
    const lines = errorLines();
    const multiline = new Error(`Bad answer from\n    at ${url}:1:1`);
    logFailure(new Logger('Federation'), 'It failed', multiline);
    logFailure(new Logger('Federation'), 'It failed', `Not an error: ${url}`);

    expect(lines()).toHaveLength(2);
    for (const line of lines()) expect(line).not.toContain('remote.example');
    expect(lines()[0]).toMatch(/^It failed: Error\nError\n\s+at /);
    expect(lines()[1]).toMatch(/^It failed: unknown/);
  });
});

describe('InboxHandlers.failed', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs no address of a fetch that failed', () => {
    const lines = errorLines();
    const handlers = new InboxHandlers(
      ...([] as unknown as ConstructorParameters<typeof InboxHandlers>),
    );
    handlers.failed(httpFailure());

    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toContain('FetchError, HTTP 503');
    expect(lines()[0]).not.toContain('remote.example');
  });
});
