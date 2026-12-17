ALTER TABLE runs ADD COLUMN parent_run_id uuid, ADD COLUMN checkpoint jsonb, ADD COLUMN artifacts jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
CREATE UNIQUE INDEX runs_one_successor ON runs(parent_run_id);
--> statement-breakpoint
UPDATE runs r SET checkpoint = c.snapshot FROM (
 SELECT DISTINCT ON (run_id) run_id, (message->'content'->0->>'text')::jsonb snapshot
 FROM session_messages WHERE message->>'role'='toolResult' AND message->>'toolName'='update_tasks' AND message->>'isError'='false'
 ORDER BY run_id,id DESC
) c WHERE r.id=c.run_id;
--> statement-breakpoint
UPDATE runs r SET artifacts = f.refs FROM (
 SELECT run_id,jsonb_agg(jsonb_build_object('id',id,'name',name,'digest',encode(sha256(bytes),'hex')) ORDER BY created_at,id) refs
 FROM office_files WHERE run_id IS NOT NULL GROUP BY run_id
) f WHERE r.id=f.run_id;
--> statement-breakpoint
UPDATE runs r SET parent_run_id = c.parent FROM (
 SELECT DISTINCT ON (m.message->>'checkpointRunId') m.run_id,(m.message->>'checkpointRunId')::uuid parent
 FROM session_messages m JOIN runs child ON child.id=m.run_id
 WHERE m.message->>'role'='user' AND m.message->>'checkpointRunId' IS NOT NULL AND child.checkpoint IS NOT NULL
 ORDER BY m.message->>'checkpointRunId',m.id DESC
) c WHERE r.id=c.run_id;
