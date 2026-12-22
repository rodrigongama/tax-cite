import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AnswerModule } from './answer/answer.module.js';
import { HealthController } from './health.controller.js';
import { AppService } from './app.service.js';
import { DbModule } from './db/db.module.js';
import { parseThrottle } from './http-config.js';
import { LlmModule } from './llm/llm.module.js';
import { StorageModule } from './storage/storage.module.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';

@Module({
  // Loads .env into process.env before the providers are created.
  imports: [
    ConfigModule.forRoot(),
    // Per-IP limit on every route; each /answer call costs money.
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const { limit, ttl } = parseThrottle(process.env);
        return { throttlers: [{ limit, ttl }] };
      },
    }),
    DbModule,
    StorageModule,
    LlmModule,
    RetrievalModule,
    AnswerModule,
  ],
  controllers: [AppController, HealthController],
  providers: [AppService, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
