import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DrizzleModule } from '@nestjs/drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';

/** Matches docker-compose.yml. The pool connects on the first query, so the app starts without a database. */
export const DEFAULT_DATABASE_URL =
  'postgresql://taxcite:taxcite@localhost:5432/taxcite';

@Module({
  imports: [
    DrizzleModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        drizzle,
        connection: config.get<string>('DATABASE_URL') ?? DEFAULT_DATABASE_URL,
      }),
    }),
  ],
  exports: [DrizzleModule],
})
export class DbModule {}
