CREATE TYPE "review_stage" AS ENUM('reading', 'planning', 'answering', 'awaiting_review', 'finishing', 'done', 'expired', 'failed');--> statement-breakpoint
CREATE TABLE "contract_review" (
	"id" text PRIMARY KEY,
	"api_key_id" text,
	"source" jsonb NOT NULL,
	"stage" "review_stage" NOT NULL,
	"draft" jsonb,
	"decision" jsonb,
	"report" jsonb,
	"error" text,
	"cost" double precision DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delete_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "contract_review_api_key_idx" ON "contract_review" ("api_key_id");--> statement-breakpoint
CREATE INDEX "contract_review_delete_after_idx" ON "contract_review" ("delete_after");--> statement-breakpoint
ALTER TABLE "contract_review" ADD CONSTRAINT "contract_review_api_key_id_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "api_key"("id") ON DELETE CASCADE;