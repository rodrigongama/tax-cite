import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module.js';
import { StorageService } from '../storage/storage.service.js';
import { DocumentsController } from './documents.controller.js';
import { DOCUMENT_BLOBS, DocumentsService } from './documents.service.js';

@Module({
  imports: [StorageModule],
  controllers: [DocumentsController],
  providers: [
    { provide: DOCUMENT_BLOBS, useExisting: StorageService },
    DocumentsService,
  ],
  exports: [DocumentsService],
})
export class DocumentsModule {}
