import { Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createCallTracer } from '../observability/call-tracer.js';
import { LlmGateway, logToFile } from './llm-gateway.js';
import { createModels, PRICES } from './models.js';

/** Sends the traces still buffered before the process exits. */
@Injectable()
class FlushTraces implements OnApplicationShutdown {
  constructor(private readonly gateway: LlmGateway) {}

  async onApplicationShutdown(): Promise<void> {
    await this.gateway.flush();
  }
}

@Module({
  providers: [
    {
      provide: LlmGateway,
      useFactory: () =>
        new LlmGateway(createModels(), {
          prices: PRICES,
          recordCall: logToFile(process.env.LLM_LOG_FILE),
          tracer: createCallTracer(),
        }),
    },
    FlushTraces,
  ],
  exports: [LlmGateway],
})
export class LlmModule {}
