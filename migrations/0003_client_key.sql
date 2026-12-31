-- Add a client idempotency key without rewriting existing field rows.
-- client_key stays NULL on rows saved before this change, including older duplicates.
-- The unique index applies only to rows that carry a key, so this migration
-- succeeds even when duplicate observations are still in the table.
-- The Pages Function adds the column only when it is missing.

ALTER TABLE field_entries ADD COLUMN client_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_field_entries_client_key
  ON field_entries (client_key)
  WHERE client_key IS NOT NULL AND client_key != '';
