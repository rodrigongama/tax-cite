import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNotNull, lte } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { document } from '../db/schema.js';
import { errorMessage } from '../llm/errors.js';
import { ToolError } from '../tools/tool-error.js';

export type DocumentKind = 'contract' | 'nfse';

/** Large enough for a scanned contract of 100 pages. */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
/** The longest a client may ask a document to be kept. */
export const MAX_RETENTION_DAYS = 30;
const SWEEP_EVERY_MS = 15 * 60 * 1000;

/** Where the bytes live: object storage in the app, a map in tests. */
export interface DocumentBlobs {
  upload(key: string, body: Uint8Array, contentType: string): Promise<unknown>;
  download(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<unknown>;
}
export const DOCUMENT_BLOBS = Symbol('DOCUMENT_BLOBS');

export interface StoredDocument {
  id: string;
  kind: DocumentKind;
  filename: string;
  size: number;
  createdAt: Date;
  /** null: deleted as soon as a tool reads it. */
  deleteAfter: Date | null;
}

/** A PDF is a contract, an NFS-e XML an invoice; anything else is refused. */
export function documentKind(bytes: Uint8Array): DocumentKind | null {
  const head = Buffer.from(bytes.subarray(0, 4096)).toString('utf8');
  if (head.startsWith('%PDF-')) return 'contract';
  if (/^\uFEFF?\s*</.test(head) && /<NFSe[\s>]/.test(head)) return 'nfse';
  return null;
}

/**
 * Files clients upload for the tools to read. Each document belongs to the
 * API key that sent it: another key gets "not found", not "forbidden", so ids
 * of other clients cannot be probed. By default a document is deleted right
 * after a tool reads it; a client may keep it up to 30 days, and expired ones
 * are swept every 15 minutes.
 */
@Injectable()
export class DocumentsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DocumentsService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(DOCUMENT_BLOBS) private readonly blobs: DocumentBlobs,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  async create(input: {
    keyId: string;
    filename: string;
    bytes: Uint8Array;
    retentionDays?: number;
  }): Promise<StoredDocument> {
    if (input.bytes.length === 0) {
      throw new BadRequestException('The file is empty.');
    }
    if (input.bytes.length > MAX_DOCUMENT_BYTES) {
      throw new BadRequestException(
        `The file is over ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`,
      );
    }
    const kind = documentKind(input.bytes);
    if (!kind) {
      throw new BadRequestException(
        'Send a contract as PDF or an NFS-e (national standard) as XML.',
      );
    }
    const days = input.retentionDays;
    if (
      days !== undefined &&
      (!Number.isInteger(days) || days < 1 || days > MAX_RETENTION_DAYS)
    ) {
      throw new BadRequestException(
        `retentionDays must be a whole number from 1 to ${MAX_RETENTION_DAYS}.`,
      );
    }
    const id = randomUUID();
    const storageKey = `documents/${input.keyId}/${id}`;
    const contentType =
      kind === 'contract' ? 'application/pdf' : 'application/xml';
    await this.blobs.upload(storageKey, input.bytes, contentType);
    const [row] = await this.db
      .insert(document)
      .values({
        id,
        apiKeyId: input.keyId,
        kind,
        filename: input.filename.slice(0, 255),
        contentType,
        size: input.bytes.length,
        storageKey,
        deleteAfter: days
          ? new Date(Date.now() + days * 24 * 60 * 60 * 1000)
          : null,
      })
      .returning();
    return this.toStored(row);
  }

  async list(keyId: string): Promise<StoredDocument[]> {
    const rows = await this.db
      .select()
      .from(document)
      .where(eq(document.apiKeyId, keyId));
    return rows.map((r) => this.toStored(r));
  }

  /**
   * The bytes of a document of this key, for a tool. A document kept "until
   * read" is deleted once the tool is done (`release`).
   */
  async open(
    id: string,
    keyId: string | null,
    expected: DocumentKind,
  ): Promise<{ bytes: Uint8Array; release: () => Promise<void> }> {
    const row = keyId ? await this.find(id, keyId) : undefined;
    if (!row) {
      throw new ToolError(
        `Document ${id} was not found. It may have been deleted after it was read; upload it again (POST /documents) with the same API key.`,
      );
    }
    if (row.kind !== expected) {
      throw new ToolError(
        row.kind === 'nfse'
          ? `Document ${id} is an NFS-e XML: read it with read_nfse.`
          : `Document ${id} is a contract PDF: read it with extract_contract.`,
      );
    }
    const bytes = await this.blobs.download(row.storageKey);
    return {
      bytes,
      release: async () => {
        if (row.deleteAfter === null) await this.remove(row);
      },
    };
  }

  /** Deletes a document of this key; false when there is none. */
  async delete(id: string, keyId: string): Promise<boolean> {
    const row = await this.find(id, keyId);
    if (!row) return false;
    await this.remove(row);
    return true;
  }

  /** Deletes every document of a key, files included: done when the key is revoked. */
  async deleteAll(keyId: string): Promise<number> {
    const rows = await this.db
      .select()
      .from(document)
      .where(eq(document.apiKeyId, keyId));
    for (const row of rows) await this.remove(row);
    return rows.length;
  }

  /** Deletes the documents whose retention ended. */
  async sweep(now = new Date()): Promise<number> {
    try {
      const rows = await this.db
        .select()
        .from(document)
        .where(
          and(isNotNull(document.deleteAfter), lte(document.deleteAfter, now)),
        );
      for (const row of rows) await this.remove(row);
      return rows.length;
    } catch (error) {
      this.logger.error(`Could not sweep documents: ${errorMessage(error)}`);
      return 0;
    }
  }

  private async find(id: string, keyId: string) {
    const [row] = await this.db
      .select()
      .from(document)
      .where(and(eq(document.id, id), eq(document.apiKeyId, keyId)));
    return row;
  }

  /** The bytes first: a row without its file is harmless, a file without its row is not. */
  private async remove(row: typeof document.$inferSelect) {
    await this.blobs.delete(row.storageKey);
    await this.db.delete(document).where(eq(document.id, row.id));
  }

  private toStored(row: typeof document.$inferSelect): StoredDocument {
    return {
      id: row.id,
      kind: row.kind,
      filename: row.filename,
      size: row.size,
      createdAt: row.createdAt,
      deleteAfter: row.deleteAfter,
    };
  }
}
