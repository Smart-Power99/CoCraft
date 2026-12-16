CREATE TABLE "session_contexts" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"rules" text NOT NULL,
	"memory" text NOT NULL,
	"policy" text NOT NULL,
	"revision" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session_contexts" ADD CONSTRAINT "session_contexts_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;