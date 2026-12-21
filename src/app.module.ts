import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AnswerModule } from './answer/answer.module.js';
import { AppService } from './app.service.js';
import { DbModule } from './db/db.module.js';
import { LlmModule } from './llm/llm.module.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';

@Module({
  // Loads .env into process.env before the providers are created.
  imports: [
    ConfigModule.forRoot(),
    DbModule,
    LlmModule,
    RetrievalModule,
    AnswerModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
