CREATE TABLE IF NOT EXISTS graveyard_presence (
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  session_id uuid NOT NULL,
  user_sub text NOT NULL CHECK (length(user_sub) BETWEEN 1 AND 255),
  user_name text NOT NULL CHECK (length(user_name) BETWEEN 1 AND 255),
  user_picture_url text,
  action text NOT NULL DEFAULT '' CHECK (length(action) <= 100),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 seconds',
  PRIMARY KEY (graveyard_id, session_id),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graveyard_presence_graveyard_seen_idx
  ON graveyard_presence (graveyard_id, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS graveyard_presence_expiry_idx
  ON graveyard_presence (expires_at);

ALTER TABLE graveyard_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_presence FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS graveyard_presence_read ON graveyard_presence;
CREATE POLICY graveyard_presence_read ON graveyard_presence FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS graveyard_presence_insert ON graveyard_presence;
CREATE POLICY graveyard_presence_insert ON graveyard_presence FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS graveyard_presence_update ON graveyard_presence;
CREATE POLICY graveyard_presence_update ON graveyard_presence FOR UPDATE
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS graveyard_presence_delete ON graveyard_presence;
CREATE POLICY graveyard_presence_delete ON graveyard_presence FOR DELETE
  USING (tenant_id = app_tenant_id());
