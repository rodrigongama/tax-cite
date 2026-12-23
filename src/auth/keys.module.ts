import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '../db/db.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ApiKeysService } from './api-keys.service.js';
import { AuthModule } from './auth.module.js';

/** What `npm run keys` needs: the database, the key provider and the documents. */
@Module({
  imports: [ConfigModule.forRoot(), DbModule, AuthModule, DocumentsModule],
  providers: [ApiKeysService],
})
export class KeysModule {}
