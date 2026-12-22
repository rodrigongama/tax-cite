import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module.js';
import {
  ContractExtractor,
  DEFAULT_EXTRACTION_MODEL,
  EXTRACTION_MODEL,
} from './contract-extractor.js';

@Module({
  imports: [LlmModule],
  providers: [
    {
      provide: EXTRACTION_MODEL,
      useFactory: () =>
        process.env.EXTRACTION_MODEL || DEFAULT_EXTRACTION_MODEL,
    },
    ContractExtractor,
  ],
  exports: [ContractExtractor],
})
export class ExtractionModule {}
