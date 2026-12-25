import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * Embedding size of the first index (bge-m3). A model with a different native
 * size needs its own column or table; models with adjustable output sizes can
 * be requested at this size to share the column.
 */
export const EMBEDDING_DIMENSIONS = 1024;

/** Model that fills `chunk.embedding` (through OpenRouter). */
export const EMBEDDING_MODEL = 'baai/bge-m3';

/** Text search config created in the first migration: Portuguese, accent-insensitive. */
export const TEXT_SEARCH_CONFIG = 'pt_unaccent';

const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

export const provisionKind = pgEnum('provision_kind', [
  'artigo',
  'paragrafo',
  'paragrafo_unico',
  'inciso',
  'alinea',
  'item',
]);

export const provisionStatus = pgEnum('provision_status', [
  'vigente',
  'revogado',
  'vetado',
  'substituido',
]);

/** A legal document (law, complementary law, code). */
export const norm = pgTable('norm', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  shortName: text('short_name').notNull().unique(), // "LC 214/2025"
  kind: text('kind').notNull(), // "lei", "lei_complementar", ...
  number: text('number').notNull(),
  year: integer('year').notNull(),
  title: text('title').notNull(),
  sourceUrl: text('source_url').notNull(),
  sourceSha256: text('source_sha256').notNull(),
  downloadedOn: date('downloaded_on', { mode: 'string' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** One unit of a norm: article, paragraph, item, sub-item. Hierarchy through parentId. */
export const provision = pgTable(
  'provision',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    normId: integer('norm_id')
      .notNull()
      .references(() => norm.id, { onDelete: 'cascade' }),
    parentId: integer('parent_id').references((): AnyPgColumn => provision.id, {
      onDelete: 'cascade',
    }),
    kind: provisionKind('kind').notNull(),
    label: text('label').notNull(), // "art. 12", "§ 3º", "III", "a"
    key: text('key').notNull(), // stable id inside the norm, built from the hierarchy ("art11§9-III-a")
    position: integer('position').notNull(), // order of appearance in the norm
    citation: text('citation').notNull(), // "LC 214/2025, art. 12, § 3º, III"
  },
  (t) => [
    uniqueIndex('provision_norm_key_uq').on(t.normId, t.key),
    index('provision_norm_position_idx').on(t.normId, t.position),
    index('provision_parent_idx').on(t.parentId),
  ],
);

/** One wording of a provision. Amendments add versions instead of overwriting text. */
export const provisionVersion = pgTable(
  'provision_version',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    provisionId: integer('provision_id')
      .notNull()
      .references(() => provision.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    status: provisionStatus('status').notNull().default('vigente'),
    amendedByNormId: integer('amended_by_norm_id').references(() => norm.id, {
      onDelete: 'set null',
    }),
    marker: text('marker'), // the source's own note, e.g. "(Redação dada pela Lei Complementar nº 227, de 2026)"
    validFrom: date('valid_from', { mode: 'string' }), // null when the source gives no date
    validTo: date('valid_to', { mode: 'string' }),
  },
  (t) => [
    index('provision_version_provision_idx').on(t.provisionId),
    index('provision_version_status_idx').on(t.status),
    // At most one current wording per provision.
    uniqueIndex('provision_version_current_uq')
      .on(t.provisionId)
      .where(sql`${t.status} = 'vigente'`),
  ],
);

/** One indexing run: a chunking strategy plus an embedding model. Lets strategies be compared side by side. */
export const chunkSet = pgTable('chunk_set', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  name: text('name').notNull().unique(),
  strategy: text('strategy').notNull(),
  params: jsonb('params').notNull().default({}),
  embeddingModel: text('embedding_model').notNull(),
  dimensions: integer('dimensions').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** What retrieval searches and the answer cites. */
export const chunk = pgTable(
  'chunk',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    chunkSetId: integer('chunk_set_id')
      .notNull()
      .references(() => chunkSet.id, { onDelete: 'cascade' }),
    provisionVersionId: integer('provision_version_id')
      .notNull()
      .references(() => provisionVersion.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull().default(0),
    content: text('content').notNull(), // text with its context header (norm and hierarchy)
    tokenCount: integer('token_count'),
    metadata: jsonb('metadata').notNull().default({}), // filters: tax, level of government, ...
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }), // filled after insertion
    tsv: tsvector('tsv').generatedAlwaysAs(
      sql`to_tsvector('pt_unaccent', content)`,
    ),
  },
  (t) => [
    uniqueIndex('chunk_set_version_ordinal_uq').on(
      t.chunkSetId,
      t.provisionVersionId,
      t.ordinal,
    ),
    index('chunk_version_idx').on(t.provisionVersionId),
    index('chunk_embedding_hnsw_idx').using(
      'hnsw',
      t.embedding.op('vector_cosine_ops'),
    ),
    index('chunk_tsv_gin_idx').using('gin', t.tsv),
  ],
);

/**
 * An API key: one client of TaxCite (a firm, a partner system). The key itself
 * is shown once, when created; only its SHA-256 is stored. `scopes` say which
 * tools it may call; `documents:upload` also needs the client's consent to
 * send its documents to the model's provider (zero data retention).
 */
export const apiKey = pgTable('api_key', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  hash: text('hash').notNull(),
  scopes: text('scopes').array().notNull(),
  consentBy: text('consent_by'),
  consentAt: timestamp('consent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

export const documentKind = pgEnum('document_kind', ['contract', 'nfse']);

/**
 * A file a client uploaded. The bytes are in object storage under
 * `storageKey`; the row says whose it is and when it goes. A document with
 * `deleteAfter` null is deleted as soon as a tool has read it.
 */
export const document = pgTable(
  'document',
  {
    id: text('id').primaryKey(),
    apiKeyId: text('api_key_id')
      .notNull()
      .references(() => apiKey.id, { onDelete: 'cascade' }),
    kind: documentKind('kind').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deleteAfter: timestamp('delete_after', { withTimezone: true }),
  },
  (t) => [
    index('document_api_key_idx').on(t.apiKeyId),
    index('document_delete_after_idx').on(t.deleteAfter),
  ],
);

export const reviewStage = pgEnum('review_stage', [
  'reading',
  'planning',
  'answering',
  'awaiting_review',
  'finishing',
  'done',
  'expired',
  'failed',
]);

/**
 * A contract review: the read model of its durable workflow (same id). The
 * workflow writes the stage, the draft and the report; the API reads them
 * here. A review started without a key has no `api_key_id`.
 */
export const contractReview = pgTable(
  'contract_review',
  {
    id: text('id').primaryKey(),
    apiKeyId: text('api_key_id').references(() => apiKey.id, {
      onDelete: 'cascade',
    }),
    /** `{ documentId }` or `{ pncpId }`. */
    source: jsonb('source').notNull(),
    stage: reviewStage('stage').notNull(),
    draft: jsonb('draft'),
    decision: jsonb('decision'),
    report: jsonb('report'),
    error: text('error'),
    /** US$ spent on model calls, failed attempts included. */
    cost: doublePrecision('cost').notNull().default(0),
    calls: integer('calls').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Deleted after this, with its workflow history. */
    deleteAfter: timestamp('delete_after', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('contract_review_api_key_idx').on(t.apiKeyId),
    index('contract_review_delete_after_idx').on(t.deleteAfter),
  ],
);
