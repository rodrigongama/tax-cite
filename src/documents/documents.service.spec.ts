import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../db/database.js';
import { apiKey, document } from '../db/schema.js';
import { ToolError } from '../tools/tool-error.js';
import {
  type DocumentBlobs,
  documentKind,
  DocumentsService,
} from './documents.service.js';

const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF');
const NFSE = new TextEncoder().encode(
  '<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe/></NFSe>',
);

class MemoryBlobs implements DocumentBlobs {
  readonly files = new Map<string, Uint8Array>();
  async upload(key: string, body: Uint8Array) {
    this.files.set(key, body);
  }
  async download(key: string) {
    const body = this.files.get(key);
    if (!body) throw new Error(`no blob ${key}`);
    return body;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

describe('documentKind', () => {
  it('reads a PDF as a contract and an NFS-e XML as an invoice', () => {
    expect(documentKind(PDF)).toBe('contract');
    expect(documentKind(NFSE)).toBe('nfse');
  });

  it('refuses other files, other XML included', () => {
    expect(documentKind(new TextEncoder().encode('hello'))).toBeNull();
    expect(
      documentKind(new TextEncoder().encode('<?xml version="1.0"?><nfeProc/>')),
    ).toBeNull();
  });
});

describe('DocumentsService', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });
  const blobs = new MemoryBlobs();
  const service = new DocumentsService(db as unknown as Database, blobs);

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await db.insert(apiKey).values([
      { id: 'firm', name: 'Firm', hash: 'x', scopes: ['documents:upload'] },
      { id: 'other', name: 'Other', hash: 'y', scopes: ['documents:upload'] },
    ]);
  });

  beforeEach(async () => {
    await db.delete(document);
    blobs.files.clear();
  });

  it('stores the bytes under the key and lists them only to it', async () => {
    const doc = await service.create({
      keyId: 'firm',
      filename: 'contrato.pdf',
      bytes: PDF,
    });
    expect(doc).toMatchObject({
      kind: 'contract',
      size: PDF.length,
      deleteAfter: null,
    });
    expect([...blobs.files.keys()]).toEqual([`documents/firm/${doc.id}`]);
    expect((await service.list('firm')).map((d) => d.id)).toEqual([doc.id]);
    expect(await service.list('other')).toEqual([]);
  });

  it('refuses an empty file, an unknown format and a retention out of range', async () => {
    const create = (bytes: Uint8Array, retentionDays?: number) =>
      service.create({ keyId: 'firm', filename: 'f', bytes, retentionDays });
    await expect(create(new Uint8Array())).rejects.toThrow('empty');
    await expect(create(new TextEncoder().encode('{}'))).rejects.toThrow('PDF');
    await expect(create(PDF, 31)).rejects.toThrow('retentionDays');
    await expect(create(PDF, 1.5)).rejects.toThrow('retentionDays');
    expect(blobs.files.size).toBe(0);
  });

  it('deletes a document kept until read once the tool is done', async () => {
    const doc = await service.create({
      keyId: 'firm',
      filename: 'n.xml',
      bytes: NFSE,
    });
    const opened = await service.open(doc.id, 'firm', 'nfse');
    expect(opened.bytes).toEqual(NFSE);
    await opened.release();
    expect(blobs.files.size).toBe(0);
    await expect(service.open(doc.id, 'firm', 'nfse')).rejects.toThrow(
      'was not found',
    );
  });

  it('keeps a document with a retention after it is read', async () => {
    const doc = await service.create({
      keyId: 'firm',
      filename: 'c.pdf',
      bytes: PDF,
      retentionDays: 7,
    });
    await (await service.open(doc.id, 'firm', 'contract')).release();
    expect(await service.list('firm')).toHaveLength(1);
  });

  it('answers another key, or none, with not found', async () => {
    const doc = await service.create({
      keyId: 'firm',
      filename: 'c.pdf',
      bytes: PDF,
    });
    await expect(service.open(doc.id, 'other', 'contract')).rejects.toThrow(
      ToolError,
    );
    await expect(service.open(doc.id, null, 'contract')).rejects.toThrow(
      'was not found',
    );
    expect(await service.delete(doc.id, 'other')).toBe(false);
    expect(blobs.files.size).toBe(1);
  });

  it('points the model to the other tool when the kind is wrong', async () => {
    const doc = await service.create({
      keyId: 'firm',
      filename: 'n.xml',
      bytes: NFSE,
    });
    await expect(service.open(doc.id, 'firm', 'contract')).rejects.toThrow(
      'read it with read_nfse',
    );
  });

  it('deletes on request and sweeps expired documents', async () => {
    const kept = await service.create({
      keyId: 'firm',
      filename: 'a.pdf',
      bytes: PDF,
      retentionDays: 1,
    });
    const other = await service.create({
      keyId: 'firm',
      filename: 'b.pdf',
      bytes: PDF,
    });
    expect(await service.delete(other.id, 'firm')).toBe(true);
    expect(await service.sweep(new Date())).toBe(0);
    expect(await service.sweep(new Date(Date.now() + 2 * 86_400_000))).toBe(1);
    expect(await service.list('firm')).toEqual([]);
    expect(blobs.files.size).toBe(0);
    expect(kept.deleteAfter).toBeInstanceOf(Date);
  });

  it('deletes every document of a key, files included', async () => {
    await service.create({ keyId: 'other', filename: 'c.pdf', bytes: PDF });
    await service.create({ keyId: 'firm', filename: 'c.pdf', bytes: PDF });
    await service.create({ keyId: 'firm', filename: 'n.xml', bytes: NFSE });
    expect(await service.deleteAll('firm')).toBe(2);
    expect(await service.list('firm')).toEqual([]);
    expect(await service.list('other')).toHaveLength(1);
    expect(blobs.files.size).toBe(1);
  });
});
