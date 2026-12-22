import { Module } from '@nestjs/common';
import { LlmGateway, logToFile } from './llm-gateway.js';
import { createModels, PRICES } from './models.js';

@Module({
  providers: [
    {
      provide: LlmGateway,
      useFactory: () =>
        new LlmGateway(createModels(), {
          prices: PRICES,
          recordCall: logToFile(process.env.LLM_LOG_FILE),
        }),
    },
  ],
  exports: [LlmGateway],
})
export class LlmModule {}
