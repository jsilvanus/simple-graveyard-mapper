-- 004_features: features on the map (buildings, trees, statues, paths, areas)
-- and their photos (P7). The geometry stays in the SVG; these rows hold the
-- name, description, link, validity and photos, linked by data-feature.
--
-- Tenant-owned, so RLS is enabled and forced, as in 003.

CREATE TABLE IF NOT EXISTS features (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('building', 'tree', 'statue', 'path', 'area')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  url text CHECK (url IS NULL OR length(url) <= 2000),
  temporary boolean NOT NULL DEFAULT false,
  valid_from date,
  valid_to date,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS features_graveyard_idx ON features (graveyard_id);

CREATE TABLE IF NOT EXISTS feature_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  feature_id uuid NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
  caption text NOT NULL DEFAULT '' CHECK (length(caption) <= 500),
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (feature_id, asset_id)
);

CREATE INDEX IF NOT EXISTS feature_photos_feature_idx ON feature_photos (feature_id, sort);

ALTER TABLE features ENABLE ROW LEVEL SECURITY;
ALTER TABLE features FORCE ROW LEVEL SECURITY;
ALTER TABLE feature_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE feature_photos FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS features_tenant ON features;
CREATE POLICY features_tenant ON features FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS feature_photos_tenant ON feature_photos;
CREATE POLICY feature_photos_tenant ON feature_photos FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
