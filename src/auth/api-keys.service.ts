import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { desc, eq } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { apiKey, contractReview } from '../db/schema.js';
import { DocumentsService } from '../documents/documents.service.js';
import type { Scope } from '../tools/tool-definitions.js';
import { ApiKeyAuth } from './api-key.auth.js';

export interface NewApiKey {
  name: string;
  scopes: Scope[];
  /** Who agreed, for the client, that its documents go to the model provider. */
  consentBy?: string;
  expiresAt?: Date;
}

/**
 * Issues and revokes API keys. Only the key's id and SHA-256 are stored: the
 * whole key is shown once, when it is created. Uploading documents needs the
 * consent recorded with the key.
 */
@Injectable()
export class ApiKeysService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: ApiKeyAuth,
    private readonly documents: DocumentsService,
  ) {}

  async create(input: NewApiKey): Promise<{ id: string; key: string }> {
    if (!input.name.trim()) throw new Error('A key needs a name.');
    if (input.scopes.length === 0) throw new Error('A key needs a scope.');
    if (input.scopes.includes('documents:upload') && !input.consentBy?.trim()) {
      throw new Error(
        'The documents:upload scope needs --consent-by: who agreed, for the client, that its documents go to the model provider.',
      );
    }
    const { key, id, hash } = this.auth.generate();
    await this.db.insert(apiKey).values({
      id,
      name: input.name.trim(),
      hash,
      scopes: input.scopes,
      consentBy: input.consentBy?.trim() || null,
      consentAt: input.consentBy?.trim() ? new Date() : null,
      expiresAt: input.expiresAt ?? null,
    });
    return { id, key };
  }

  list() {
    return this.db
      .select({
        id: apiKey.id,
        name: apiKey.name,
        scopes: apiKey.scopes,
        consentBy: apiKey.consentBy,
        consentAt: apiKey.consentAt,
        createdAt: apiKey.createdAt,
        expiresAt: apiKey.expiresAt,
        revokedAt: apiKey.revokedAt,
      })
      .from(apiKey)
      .orderBy(desc(apiKey.createdAt));
  }

  /** Stops the key at once and deletes the documents it uploaded. */
  /** Stops the key at once and deletes its documents and reviews. */
  async revoke(id: string): Promise<{ documents: number; reviews: number }> {
    const [row] = await this.db
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(eq(apiKey.id, id))
      .returning({ id: apiKey.id });
    if (!row) throw new Error(`No API key with id ${id}.`);
    const documents = await this.documents.deleteAll(id);
    // A review still running stops at its next step, when it finds its record gone.
    const reviews = await this.db
      .delete(contractReview)
      .where(eq(contractReview.apiKeyId, id))
      .returning({ id: contractReview.id });
    return { documents, reviews: reviews.length };
  }
}
