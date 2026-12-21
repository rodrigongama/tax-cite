import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import { RetrievalModule } from '../retrieval/retrieval.module.js';
import { AnswerController } from './answer.controller.js';
import {
  ANSWER_CONTEXT,
  ANSWER_CONTEXTS,
  ANSWER_MODEL,
  type AnswerContext,
  AnswerService,
  DEFAULT_ANSWER_CONTEXT,
  DEFAULT_ANSWER_MODEL,
} from './answer.service.js';

@Module({
  imports: [RetrievalModule, LlmModule],
  controllers: [AnswerController],
  providers: [
    {
      provide: ANSWER_MODEL,
      useFactory: () => process.env.ANSWER_MODEL || DEFAULT_ANSWER_MODEL,
    },
    {
      provide: ANSWER_CONTEXT,
      useFactory: (): AnswerContext => {
        const value = process.env.ANSWER_CONTEXT || DEFAULT_ANSWER_CONTEXT;
        if (!ANSWER_CONTEXTS.includes(value as AnswerContext)) {
          throw new Error(
            `ANSWER_CONTEXT must be one of ${ANSWER_CONTEXTS.join(', ')}, got "${value}".`,
          );
        }
        return value as AnswerContext;
      },
    },
    AnswerService,
  ],
  exports: [AnswerService],
})
export class AnswerModule {}
