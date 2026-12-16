/** One Server-Sent Events message, as a reader of the stream gets it. */
export interface StreamEvent {
  event: string;
  data: unknown;
}

/**
 * An open `GET /notifications/stream`, read as the web app reads it: with
 * fetch, the token in the header.
 */
export class EventReader {
  private buffer = '';
  private readonly events: StreamEvent[] = [];
  private readonly decoder = new TextDecoder();
  /** A read that a timeout left waiting: the next one takes its chunk. */
  private pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  ended = false;

  private constructor(
    readonly response: Response,
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
  ) {}

  static async open(base: string, token: string): Promise<EventReader> {
    const response = await fetch(`${base}/api/v1/notifications/stream`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return new EventReader(response, response.body!.getReader());
  }

  /** The next event that `match`es, waiting for it (comments skipped). */
  async next(
    match: (event: StreamEvent) => boolean,
    timeoutMs = 5000,
  ): Promise<StreamEvent> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.events.findIndex(match);
      if (found >= 0) return this.events.splice(found, 1)[0];
      if (this.ended) throw new Error('The stream ended');
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('No such event in time');
      await this.read(left);
    }
  }

  /** Waits for the server to end the stream. */
  async end(timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.ended) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('The stream is still open');
      await this.read(left);
    }
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }

  private async read(timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    this.pending ??= this.reader.read();
    const result = await Promise.race([this.pending, timeout]);
    clearTimeout(timer);
    if (result === 'timeout') return;
    this.pending = null;
    if (result.done) {
      this.ended = true;
      return;
    }
    this.buffer += this.decoder.decode(result.value, { stream: true });
    let end: number;
    while ((end = this.buffer.indexOf('\n\n')) >= 0) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event: '));
      const data = lines.find((line) => line.startsWith('data: '));
      if (event && data) {
        this.events.push({
          event: event.slice('event: '.length),
          data: JSON.parse(data.slice('data: '.length)),
        });
      }
    }
  }
}
