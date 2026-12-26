import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Authenticate } from '@nestjs/authentication';
import { McpModule } from '@nestjs/mcp';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { AnswerModule } from './answer/answer.module.js';
import { AuthModule } from './auth/auth.module.js';
import { HealthController } from './health.controller.js';
import { ReviewModule } from './review/review.module.js';
import { HttpThrottlerGuard } from './http-throttler.guard.js';
import { AppService } from './app.service.js';
import { DbModule } from './db/db.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import {
  parseMcpThrottleLimit,
  parseThrottle,
  throttlerOptions,
} from './http-config.js';
import { mcpServerOptions } from './mcp/mcp-options.js';
import { McpServerModule } from './mcp/mcp-server.module.js';
import { LlmModule } from './llm/llm.module.js';
import { StorageModule } from './storage/storage.module.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';
import { TraceContentInterceptor } from './observability/trace-content.interceptor.js';

@Module({
  // Loads .env into process.env before the providers are created.
  imports: [
    ConfigModule.forRoot(),
    // Per-client limit on every route; each /answer call costs money.
    ThrottlerModule.forRootAsync({
      useFactory: () => throttlerOptions(process.env),
    }),
    DbModule,
    // Before the modules whose routes it guards; its guard is global.
    AuthModule,
    StorageModule,
    LlmModule,
    RetrievalModule,
    AnswerModule,
    DocumentsModule,
    ReviewModule,
    McpServerModule,
    // Streamable HTTP at /mcp. Callers without a key are served, with the
    // public scopes; the route has its own, higher limit (MCP_THROTTLE_LIMIT).
    McpModule.forRoot({
      ...mcpServerOptions(),
      include: [McpServerModule],
      decorators: [
        Authenticate({ optional: true }),
        Throttle({
          default: {
            limit: parseMcpThrottleLimit(process.env),
            ttl: parseThrottle(process.env).ttl,
          },
        }),
      ],
    }),
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: HttpThrottlerGuard },
    // Anonymous requests' model calls may be traced with their text; keyed ones never.
    { provide: APP_INTERCEPTOR, useClass: TraceContentInterceptor },
  ],
})
export class AppModule {}
