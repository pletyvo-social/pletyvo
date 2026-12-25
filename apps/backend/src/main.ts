import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { APP_OPTIONS, configureApp } from './app.setup.js';
import type { Env } from './config/env.schema.js';
import { allowLongUploads } from './media/upload-timeout.js';

async function bootstrap() {
  // Buffered until configureApp() installs the logger.
  const app = configureApp(
    await NestFactory.create(AppModule, { ...APP_OPTIONS, bufferLogs: true }),
  );
  const config: ConfigService<Env, true> = app.get(ConfigService);
  allowLongUploads(app.getHttpServer(), config);
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
