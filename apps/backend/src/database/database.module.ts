import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { dataSourceOptions } from './data-source-options.js';
import { databaseConfig } from './database.config.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule.forFeature(databaseConfig)],
      inject: [databaseConfig.KEY],
      useFactory: (db: ConfigType<typeof databaseConfig>) => ({
        ...dataSourceOptions(db),
        autoLoadEntities: true,
        // Off in production, where a release step migrates (DB_RUN_MIGRATIONS).
        migrationsRun: db.DB_RUN_MIGRATIONS,
      }),
    }),
  ],
})
export class DatabaseModule {}
