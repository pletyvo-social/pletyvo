import { Module } from '@nestjs/common';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromTypeOrm, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { DataSource } from 'typeorm';
import { ClockModule } from '../common/clock.js';
import { OutboxDeadLettersCleanup } from './outbox-dead-letters.cleanup.js';

/**
 * The transactional outbox (@nestjs/outbox) on this database: work that must
 * reach something outside it, recorded with `Outbox.add()` in the
 * transaction that makes the change it tells, so the two commit together or
 * not at all. A relay, in every instance, hands each committed message to
 * its `@OnOutboxMessage()` handler, then deletes it; `Outbox.notify()`
 * after the commit wakes it at once, and it polls every second for the
 * rest (retries, what other instances recorded, what waited through a
 * restart). Messages that share a key go one at a time, in the order their
 * transactions committed, whichever instance recorded them: a claim takes a
 * message only once those before it in its key are done (`FOR UPDATE SKIP
 * LOCKED`, under a lock), so instances never hand off the same message at
 * once, nor one ahead of its key. What other servers are sent goes this
 * way (src/federation/federation-outbox.ts).
 *
 * A handler that fails, or takes more than 10 s (the relay's next claim
 * waits for it), is tried again later, waiting longer each time (1 s,
 * doubling up to 10 min, less by up to half at random): 25 tries over
 * about one and a quarter to two and a half hours, which a Redis restart
 * or a short outage fits in. Each failure is logged by the message's topic
 * and id. Then the message is set aside as a dead letter (logged too, and
 * kept in nest_outbox.dead_letters for 30 days, OutboxDeadLettersCleanup),
 * and the later messages of its key go on without it. While the database
 * itself is down nothing is claimed, so no try is spent.
 *
 * Its tables are the store's, in the schema nest_outbox, created by a
 * migration (FederationOutbox1797200000000) as the rest of the schema is:
 * the store only checks them (`migrate: false`). On shutdown the relay stops
 * claiming, lets what it is handing off finish (before Fedify's queue and
 * Redis close, FederationService) and releases what it claimed but hadn't
 * started, for another instance or the next start to take.
 */
@Module({
  imports: [
    ClockModule,
    // The relay as it comes: a poll every second, claims leased for 30 s,
    // 10 s for each hand-off.
    OutboxModule.forRoot({
      retry: { attempts: 25, backoff: { delay: '1s', maxDelay: '10m' } },
    }),
  ],
  providers: [
    {
      provide: PostgresOutboxStore,
      inject: [DataSource, OutboxStorage],
      useFactory: (dataSource: DataSource, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          { executor: fromTypeOrm(dataSource), migrate: false },
          storage,
        ),
    },
    OutboxDeadLettersCleanup,
  ],
})
export class DatabaseOutboxModule {}
