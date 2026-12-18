import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { OutboxEvents } from '@nestjs/outbox';

/**
 * Logs each outbox message the relay is done with: its topic and id, and
 * how long its handlers took (they hand activities to federation's queue,
 * which logs each delivery itself, FederationLogging). The relay itself
 * logs only its retries and dead letters, under the same context. Only an
 * instance that runs the relay (BACKGROUND_JOBS) has anything to log.
 */
@Injectable()
export class OutboxRelayLog implements OnModuleInit {
  private readonly logger = new Logger('OutboxRelay');

  constructor(private readonly events: OutboxEvents) {}

  onModuleInit(): void {
    // Ends with the app: OutboxEvents completes on shutdown, after the
    // relay's last messages.
    this.events.events$.subscribe((event) => {
      if (event.type !== 'published') return;
      const { topic, id } = event.message;
      this.logger.log(
        `Handled ${topic} ${id} in ${Math.round(event.durationMs)} ms`,
      );
    });
  }
}
