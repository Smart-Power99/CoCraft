CREATE TABLE account_agents (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  agents jsonb NOT NULL,
  revision integer NOT NULL
);
