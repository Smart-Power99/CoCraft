ALTER TABLE room_members ADD COLUMN session_id uuid UNIQUE REFERENCES sessions(id) ON DELETE SET NULL;
