import { Module } from '@nestjs/common';
import { AnswerModule } from '../answer/answer.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ExtractionModule } from '../extraction/extraction.module.js';
import { RetrievalModule } from '../retrieval/retrieval.module.js';
import { ReviewModule } from '../review/review.module.js';
import { createCnpjLookup } from './cnpj-lookup.js';
import { ContractReadingModule } from './contract-reading.js';
import { CNPJ_LOOKUP, TaxCiteTools } from './taxcite-tools.service.js';

@Module({
  imports: [
    RetrievalModule,
    AnswerModule,
    ExtractionModule,
    DocumentsModule,
    ContractReadingModule,
    ReviewModule,
  ],
  providers: [
    TaxCiteTools,
    { provide: CNPJ_LOOKUP, useFactory: () => createCnpjLookup() },
  ],
  exports: [TaxCiteTools],
})
export class ToolsModule {}
