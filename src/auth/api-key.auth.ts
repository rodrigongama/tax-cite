import { Injectable } from '@nestjs/common';
import { ApiKeyProvider, AuthenticationRegistry } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { apiKey } from '../db/schema.js';
import type { Scope } from '../tools/tool-definitions.js';
import type { Client } from './client.js';

/** Keys look like `taxcite_<id>_<secret>`; the prefix lets secret scanners find a leaked one. */
export const API_KEY_PREFIX = 'taxcite';

/**
 * `Authorization: Bearer taxcite_...`. The key is looked up on every request,
 * so a revoked key or a changed scope takes effect at once.
 */
@Injectable()
export class ApiKeyAuth extends ApiKeyProvider<Client> {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    registry: AuthenticationRegistry,
  ) {
    super({ prefix: API_KEY_PREFIX });
    registry.registerProvider(this, { order: 1 });
  }

  protected async findKey(id: string) {
    const [row] = await this.db
      .select()
      .from(apiKey)
      .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt)));
    if (!row) return null;
    return {
      hash: row.hash,
      expiresAt: row.expiresAt,
      user: {
        keyId: row.id,
        name: row.name,
        scopes: row.scopes as Scope[],
        consentBy: row.consentBy,
        consentAt: row.consentAt,
      },
    };
  }
}
