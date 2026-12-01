-- 003_maps: uploaded assets, map working copies, published versions and the
-- index derived from the latest published version (P4).
--
-- Tenant context comes from app.tenant_id (set by withTenant). Every table here
-- is tenant-owned, so each one gets RLS enabled and forced.
--
-- map_versions is append-only: it has SELECT and INSERT policies only, so the
-- app role cannot update or delete a published version.

CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('background', 'photo')),
  storage_key text NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 500),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 26214400),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS assets_graveyard_idx ON assets (graveyard_id);

ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assets_tenant ON assets;
CREATE POLICY assets_tenant ON assets FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- One working copy per graveyard. lock_version increases on every save, so a
-- stale save is refused with 409.
CREATE TABLE IF NOT EXISTS map_working_copies (
  graveyard_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  svg text NOT NULL CHECK (length(svg) BETWEEN 1 AND 6291456),
  lock_version integer NOT NULL DEFAULT 1 CHECK (lock_version >= 1),
  base_version_no integer CHECK (base_version_no IS NULL OR base_version_no >= 1),
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 255),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE map_working_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE map_working_copies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS working_copies_tenant ON map_working_copies;
CREATE POLICY working_copies_tenant ON map_working_copies FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Published versions. Never updated or deleted.
CREATE TABLE IF NOT EXISTS map_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no >= 1),
  svg text NOT NULL CHECK (length(svg) BETWEEN 1 AND 6291456),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (graveyard_id, version_no),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE map_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE map_versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS versions_read ON map_versions;
CREATE POLICY versions_read ON map_versions FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS versions_append ON map_versions;
CREATE POLICY versions_append ON map_versions FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- Index of the latest published version. Rebuilt in the publish transaction
-- from index(doc); the SVG stays the source of truth.
CREATE TABLE IF NOT EXISTS idx_sections (
  pk uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_no integer NOT NULL,
  id text,
  section text,
  tag text NOT NULL,
  points jsonb,
  d text,
  bbox jsonb,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sections_graveyard_idx ON idx_sections (graveyard_id, section);

CREATE TABLE IF NOT EXISTS idx_lines (
  pk uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_no integer NOT NULL,
  id text,
  section text,
  line integer,
  side text,
  points jsonb,
  start_index integer,
  end_index integer,
  grave_count integer,
  midline jsonb,
  place_from integer,
  place_to integer,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lines_graveyard_idx ON idx_lines (graveyard_id, section, line);

CREATE TABLE IF NOT EXISTS idx_grave_points (
  pk uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_no integer NOT NULL,
  id text,
  section text,
  line integer,
  place integer,
  slot text,
  x double precision,
  y double precision,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_grave_points_graveyard_idx
  ON idx_grave_points (graveyard_id, section, line);

CREATE TABLE IF NOT EXISTS idx_features (
  pk uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_no integer NOT NULL,
  id text,
  layer text NOT NULL,
  kind text NOT NULL,
  feature text,
  name text,
  tag text NOT NULL,
  points jsonb,
  d text,
  cx double precision,
  cy double precision,
  r double precision,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_features_graveyard_idx ON idx_features (graveyard_id, kind);

ALTER TABLE idx_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE idx_sections FORCE ROW LEVEL SECURITY;
ALTER TABLE idx_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE idx_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE idx_grave_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE idx_grave_points FORCE ROW LEVEL SECURITY;
ALTER TABLE idx_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE idx_features FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS idx_sections_tenant ON idx_sections;
CREATE POLICY idx_sections_tenant ON idx_sections FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS idx_lines_tenant ON idx_lines;
CREATE POLICY idx_lines_tenant ON idx_lines FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS idx_grave_points_tenant ON idx_grave_points;
CREATE POLICY idx_grave_points_tenant ON idx_grave_points FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS idx_features_tenant ON idx_features;
CREATE POLICY idx_features_tenant ON idx_features FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
