import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import type { INestApplication } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { getDrizzleToken } from '@nestjs/drizzle';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AnswerController } from '../answer/answer.controller.js';
import { AnswerService } from '../answer/answer.service.js';
import { DocumentsController } from '../documents/documents.controller.js';
import {
  DOCUMENT_BLOBS,
  DocumentsService,
} from '../documents/documents.service.js';
import { documentBodyParser } from '../http-config.js';
import { ApiKeyAuth } from './api-key.auth.js';
import { ApiKeysService } from './api-keys.service.js';

const PDF = Buffer.from('%PDF-1.7\n%%EOF');

describe('API keys over HTTP', () => {
  const db = drizzle({
    client: new PGlite({ extensions: { vector, unaccent } }),
  });
  const blobs = new Map<string, Uint8Array>();
  const answer = vi.fn(async () => ({
    status: 'answered',
    text: 'ok',
    sources: [],
  }));
  let app: INestApplication;
  let keys: ApiKeysService;
  let reader: string;
  let firm: { id: string; key: string };

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    const moduleRef = await Test.createTestingModule({
      imports: [AuthenticationModule.forRoot({})],
      controllers: [AnswerController, DocumentsController],
      providers: [
        ApiKeyAuth,
        ApiKeysService,
        DocumentsService,
        { provide: getDrizzleToken(), useValue: db },
        { provide: AnswerService, useValue: { answer } },
        {
          provide: DOCUMENT_BLOBS,
          useValue: {
            upload: async (k: string, b: Uint8Array) => blobs.set(k, b),
            download: async (k: string) => blobs.get(k)!,
            delete: async (k: string) => blobs.delete(k),
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use('/documents', documentBodyParser());
    await app.init();
    keys = app.get(ApiKeysService);
    reader = (
      await keys.create({ name: 'Reader', scopes: ['legislation:read'] })
    ).key;
    firm = await keys.create({
      name: 'Firm',
      scopes: ['legislation:read', 'answer', 'extract', 'documents:upload'],
      consentBy: 'Ana Souza, partner',
    });
  });

  afterAll(() => app.close());

  const upload = (key?: string) => {
    const req = request(app.getHttpServer())
      .post('/documents?filename=contrato.pdf')
      .set('content-type', 'application/pdf');
    if (key) req.set('authorization', `Bearer ${key}`);
    return req.send(PDF);
  };

  it('stores only the id and a hash of the key', async () => {
    const [row] = (await keys.list()).filter((k) => k.id === firm.id);
    expect(firm.key).toMatch(new RegExp(`^taxcite_${firm.id}_`));
    // The secret may itself contain "_", so take everything after the id.
    const secret = firm.key.slice(`taxcite_${firm.id}_`.length);
    expect(secret.length).toBeGreaterThan(20);
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(row.consentBy).toBe('Ana Souza, partner');
    expect(row.consentAt).toBeInstanceOf(Date);
  });

  it('refuses documents:upload without a recorded consent', async () => {
    await expect(
      keys.create({ name: 'X', scopes: ['documents:upload'] }),
    ).rejects.toThrow('--consent-by');
  });

  it('answers without a key, as the public demo does', async () => {
    await request(app.getHttpServer())
      .post('/answer')
      .send({ question: 'O que é tributo?' })
      .expect(201);
  });

  it('gives 401 for a key that does not exist', async () => {
    await request(app.getHttpServer())
      .post('/answer')
      .set('authorization', 'Bearer taxcite_nope_nope')
      .send({ question: 'O que é tributo?' })
      .expect(401);
  });

  it('gives 403 to a key without the scope', async () => {
    const res = await request(app.getHttpServer())
      .post('/answer')
      .set('authorization', `Bearer ${reader}`)
      .send({ question: 'O que é tributo?' })
      .expect(403);
    expect(res.body.message).toContain('"answer" scope');
  });

  it('needs a key with consent to upload', async () => {
    await upload().expect(401);
    await upload(reader).expect(403);
    const res = await upload(firm.key).expect(201);
    expect(res.body).toMatchObject({
      kind: 'contract',
      filename: 'contrato.pdf',
    });
    const list = await request(app.getHttpServer())
      .get('/documents')
      .set('authorization', `Bearer ${firm.key}`)
      .expect(200);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([res.body.id]);
  });

  it('stops a revoked key at once and deletes its documents', async () => {
    const own = await keys.create({
      name: 'Leaving',
      scopes: ['documents:upload'],
      consentBy: 'Bruno',
    });
    await upload(own.key).expect(201);
    expect(await keys.revoke(own.id)).toEqual({ documents: 1, reviews: 0 });
    await upload(own.key).expect(401);
    expect([...blobs.keys()].some((k) => k.includes(own.id))).toBe(false);
  });
});
