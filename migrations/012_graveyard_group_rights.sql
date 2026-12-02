-- 012_graveyard_group_rights: store per-graveyard OIDC group rights on sessions.

ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS graveyard_group_rights jsonb NOT NULL DEFAULT '{}'::jsonb;
