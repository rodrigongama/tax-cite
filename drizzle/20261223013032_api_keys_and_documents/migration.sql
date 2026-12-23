CREATE TYPE "document_kind" AS ENUM('contract', 'nfse');--> statement-breakpoint
CREATE TABLE "api_key" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"consent_by" text,
	"consent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "document" (
	"id" text PRIMARY KEY,
	"api_key_id" text NOT NULL,
	"kind" "document_kind" NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delete_after" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "document_api_key_idx" ON "document" ("api_key_id");--> statement-breakpoint
CREATE INDEX "document_delete_after_idx" ON "document" ("delete_after");--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_api_key_id_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "api_key"("id") ON DELETE CASCADE;