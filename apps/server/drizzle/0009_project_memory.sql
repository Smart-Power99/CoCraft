ALTER TABLE "projects" ADD COLUMN "auto_notes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "auto_enabled" boolean DEFAULT true NOT NULL;