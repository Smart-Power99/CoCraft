CREATE TABLE rooms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 owner_id uuid NOT NULL REFERENCES accounts(id), invite uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
 revision integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE room_members (
 room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 account_id uuid NOT NULL REFERENCES accounts(id), PRIMARY KEY(room_id,account_id)
);
--> statement-breakpoint
CREATE TABLE room_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 author uuid NOT NULL REFERENCES accounts(id), body text NOT NULL, title text, kind text, bytes bytea,
 x integer NOT NULL, y integer NOT NULL, version integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX room_timeline ON room_items(room_id,created_at);
