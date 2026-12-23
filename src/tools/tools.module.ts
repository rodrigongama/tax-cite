import { Module } from '@nestjs/common';
import { AnswerModule } from '../answer/answer.module.js';
import { createPncpClient } from '../contracts/pncp-client.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ExtractionModule } from '../extraction/extraction.module.js';
import { createOcrEngine } from '../extraction/pdf-text.js';
import { RetrievalModule } from '../retrieval/retrieval.module.js';
import { createCnpjLookup } from './cnpj-lookup.js';
import {
  CNPJ_LOOKUP,
  OCR_ENGINE_FACTORY,
  PNCP_CLIENT,
  TaxCiteTools,
} from './taxcite-tools.service.js';

@Module({
  imports: [RetrievalModule, AnswerModule, ExtractionModule, DocumentsModule],
  providers: [
    TaxCiteTools,
    { provide: CNPJ_LOOKUP, useFactory: () => createCnpjLookup() },
    // A tool call waits on it, so fewer retries than the corpus CLI.
    {
      provide: PNCP_CLIENT,
      useFactory: () => createPncpClient({ maxRetries: 2, retryDelayMs: 1000 }),
    },
    { provide: OCR_ENGINE_FACTORY, useValue: createOcrEngine },
  ],
  exports: [TaxCiteTools],
})
export class ToolsModule {}
