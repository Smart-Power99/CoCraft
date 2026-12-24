ALTER TABLE installed_skills ADD COLUMN files jsonb NOT NULL DEFAULT '[]'::jsonb,
ADD COLUMN previous_files jsonb;
