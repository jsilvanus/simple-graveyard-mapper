-- 013_background_tilesets: multi-tile background packages (.sigma) and tile asset kind.

ALTER TABLE assets DROP CONSTRAINT IF EXISTS assets_kind_check;
ALTER TABLE assets ADD CONSTRAINT assets_kind_check CHECK (kind IN ('background', 'photo', 'tile'));

CREATE TABLE IF NOT EXISTS background_tilesets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  manifest jsonb NOT NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS background_tilesets_graveyard_idx
  ON background_tilesets (graveyard_id);

ALTER TABLE background_tilesets ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_tilesets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS background_tilesets_tenant ON background_tilesets;
CREATE POLICY background_tilesets_tenant ON background_tilesets FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
