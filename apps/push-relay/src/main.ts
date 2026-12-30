import { type Config, configFrom } from './config.ts';
import { createRelay } from './server.ts';

let config: Config;
try {
  config = configFrom(process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const relay = createRelay(config, { log: console.error });
relay.listen(config.PORT, () =>
  console.log(`Listening on port ${config.PORT} for ${config.PUBLIC_URL}`),
);

// Takes nothing new, and stops once what it has is answered.
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => relay.close(() => process.exit(0)));
