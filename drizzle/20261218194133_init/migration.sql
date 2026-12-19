CREATE TYPE "provision_kind" AS ENUM('artigo', 'paragrafo', 'paragrafo_unico', 'inciso', 'alinea', 'item');--> statement-breakpoint
CREATE TYPE "provision_status" AS ENUM('vigente', 'revogado', 'vetado', 'substituido');--> statement-breakpoint
CREATE TABLE "chunk" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chunk_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"chunk_set_id" integer NOT NULL,
	"provision_version_id" integer NOT NULL,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"content" text NOT NULL,
	"token_count" integer,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	"embedding" vector(1024),
	"tsv" tsvector GENERATED ALWAYS AS (to_tsvector('pt_unaccent', content)) STORED
);
--> statement-breakpoint
CREATE TABLE "chunk_set" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chunk_set_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL UNIQUE,
	"strategy" text NOT NULL,
	"params" jsonb DEFAULT '{}' NOT NULL,
	"embedding_model" text NOT NULL,
	"dimensions" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "norm" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "norm_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"short_name" text NOT NULL UNIQUE,
	"kind" text NOT NULL,
	"number" text NOT NULL,
	"year" integer NOT NULL,
	"title" text NOT NULL,
	"source_url" text NOT NULL,
	"source_sha256" text NOT NULL,
	"downloaded_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provision" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "provision_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"norm_id" integer NOT NULL,
	"parent_id" integer,
	"kind" "provision_kind" NOT NULL,
	"label" text NOT NULL,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	"citation" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provision_version" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "provision_version_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"provision_id" integer NOT NULL,
	"text" text NOT NULL,
	"status" "provision_status" DEFAULT 'vigente'::"provision_status" NOT NULL,
	"amended_by_norm_id" integer,
	"marker" text,
	"valid_from" date,
	"valid_to" date
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_set_version_ordinal_uq" ON "chunk" ("chunk_set_id","provision_version_id","ordinal");--> statement-breakpoint
CREATE INDEX "chunk_version_idx" ON "chunk" ("provision_version_id");--> statement-breakpoint
CREATE INDEX "chunk_embedding_hnsw_idx" ON "chunk" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chunk_tsv_gin_idx" ON "chunk" USING gin ("tsv");--> statement-breakpoint
CREATE UNIQUE INDEX "provision_norm_key_uq" ON "provision" ("norm_id","key");--> statement-breakpoint
CREATE INDEX "provision_norm_position_idx" ON "provision" ("norm_id","position");--> statement-breakpoint
CREATE INDEX "provision_parent_idx" ON "provision" ("parent_id");--> statement-breakpoint
CREATE INDEX "provision_version_provision_idx" ON "provision_version" ("provision_id");--> statement-breakpoint
CREATE INDEX "provision_version_status_idx" ON "provision_version" ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "provision_version_current_uq" ON "provision_version" ("provision_id") WHERE "status" = 'vigente';--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_chunk_set_id_chunk_set_id_fkey" FOREIGN KEY ("chunk_set_id") REFERENCES "chunk_set"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_provision_version_id_provision_version_id_fkey" FOREIGN KEY ("provision_version_id") REFERENCES "provision_version"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provision" ADD CONSTRAINT "provision_norm_id_norm_id_fkey" FOREIGN KEY ("norm_id") REFERENCES "norm"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provision" ADD CONSTRAINT "provision_parent_id_provision_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "provision"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provision_version" ADD CONSTRAINT "provision_version_provision_id_provision_id_fkey" FOREIGN KEY ("provision_id") REFERENCES "provision"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provision_version" ADD CONSTRAINT "provision_version_amended_by_norm_id_norm_id_fkey" FOREIGN KEY ("amended_by_norm_id") REFERENCES "norm"("id") ON DELETE SET NULL;