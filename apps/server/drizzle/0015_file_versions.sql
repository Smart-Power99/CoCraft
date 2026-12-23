ALTER TABLE office_files ADD COLUMN parent_id text, ADD COLUMN restored_from text;
--> statement-breakpoint
CREATE UNIQUE INDEX office_files_one_revision ON office_files (session_id, parent_id);
