import { Module } from '@nestjs/common';
import { AnswerModule } from '../answer/answer.module.js';
import { DbModule } from '../db/db.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ExtractionModule } from '../extraction/extraction.module.js';
import { DEFAULT_ANSWER_MODEL } from '../answer/answer.service.js';
import { LlmModule } from '../llm/llm.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ContractReadingModule } from '../tools/contract-reading.js';
import { REVIEW_MODEL, ReviewPipeline } from './review-pipeline.service.js';

/**
 * The steps of a review without the workflow around them: what the review
 * eval loads, so it runs no worker and needs no workflow tables.
 */
@Module({
  imports: [
    DbModule,
    StorageModule,
    LlmModule,
    AnswerModule,
    ExtractionModule,
    DocumentsModule,
    ContractReadingModule,
  ],
  providers: [
    { provide: REVIEW_MODEL, useValue: DEFAULT_ANSWER_MODEL },
    ReviewPipeline,
  ],
  exports: [ReviewPipeline],
})
export class ReviewPipelineModule {}
