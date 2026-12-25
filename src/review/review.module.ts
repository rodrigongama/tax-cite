import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import {
  AesGcmPayloadCodec,
  WorkflowStorage,
  WorkflowsModule,
  type WorkflowsModuleOptions,
} from '@nestjs/workflows';
import { fromDrizzle, PostgresWorkflowStore } from '@nestjs/workflows/postgres';
import type { Database } from '../db/database.js';
import { DbModule } from '../db/db.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ContractReviewWorkflow } from './contract-review.workflow.js';
import { ReviewPipelineModule } from './review-pipeline.module.js';
import { ReviewRecords } from './review-records.service.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

/**
 * Options of the workflow engine. With WORKFLOWS_PAYLOAD_KEY (32 random bytes,
 * base64), what the reviews keep in their history (the extracted contract,
 * the answers, the decision) is encrypted before it reaches the database.
 */
export function workflowsOptions(
  env: Record<string, string | undefined>,
): WorkflowsModuleOptions {
  const key = env.WORKFLOWS_PAYLOAD_KEY?.trim();
  if (!key) {
    if (env.NODE_ENV === 'production') {
      new Logger('ReviewModule').warn(
        'WORKFLOWS_PAYLOAD_KEY is not set: review history is stored unencrypted.',
      );
    }
    return {};
  }
  if (Buffer.from(key, 'base64').length !== 32) {
    throw new Error(
      'WORKFLOWS_PAYLOAD_KEY must be 32 bytes in base64 (openssl rand -base64 32).',
    );
  }
  return {
    codec: new AesGcmPayloadCodec({ keys: { k1: key }, current: 'k1' }),
  };
}

@Module({
  imports: [
    WorkflowsModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        workflowsOptions({
          WORKFLOWS_PAYLOAD_KEY: config.get('WORKFLOWS_PAYLOAD_KEY'),
          NODE_ENV: config.get('NODE_ENV'),
        }),
    }),
    DbModule,
    DocumentsModule,
    ReviewPipelineModule,
  ],
  controllers: [ReviewsController],
  providers: [
    {
      // Tables created by the migrations in drizzle/, not at startup.
      provide: PostgresWorkflowStore,
      inject: [getDrizzleToken(), WorkflowStorage],
      useFactory: (db: Database, storage: WorkflowStorage) =>
        new PostgresWorkflowStore(
          { executor: fromDrizzle(db), migrate: false },
          storage,
        ),
    },
    ReviewRecords,
    ContractReviewWorkflow,
    ReviewsService,
  ],
  exports: [ReviewsService],
})
export class ReviewModule {}
