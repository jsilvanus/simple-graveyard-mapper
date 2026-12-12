-- 017_event_sourcing_edit_log: Add event sourcing with edit log and archive
--
-- Implements Phase 2 event sourcing architecture:
-- - Base SVG versions (snapshots/checkpoints)
-- - Edit log (append-only action log)
-- - Edit archive (historical record after checkpoint)
-- - Full audit trail for undo/recovery
--
-- Working copy = base SVG version + replay edit log entries
-- Saves append small edit entries (not full SVG copies)
-- Periodic checkpoints create new base versions and archive old edits

-- ============================================================================
-- TABLE 1: Versioned SVG snapshots (checkpoints)
-- ============================================================================
-- Immutable base snapshots. Each checkpoint is a frozen SVG at a point in time.
-- Working copies replay edits on top of the latest snapshot.
CREATE TABLE IF NOT EXISTS graveyard_svg_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  svg_content text NOT NULL CHECK (length(svg_content) BETWEEN 1 AND 6291456),
  is_draft boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  UNIQUE (graveyard_id, version_number),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graveyard_svg_versions_graveyard_idx 
  ON graveyard_svg_versions (graveyard_id, version_number DESC);

ALTER TABLE graveyard_svg_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_svg_versions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS svg_versions_read ON graveyard_svg_versions;
CREATE POLICY svg_versions_read ON graveyard_svg_versions FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS svg_versions_insert ON graveyard_svg_versions;
CREATE POLICY svg_versions_insert ON graveyard_svg_versions FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- ============================================================================
-- TABLE 2: Edit log (append-only action log)
-- ============================================================================
-- Every atomic change is logged here. Immutable and ordered.
-- After checkpoints, old entries are archived to graveyard_edit_archive.
-- Current working copy = latest base version + replay edit log entries
CREATE TABLE IF NOT EXISTS graveyard_edit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  edit_sequence integer NOT NULL CHECK (edit_sequence >= 1),
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 255),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 100),
  element_id text NOT NULL CHECK (length(element_id) BETWEEN 1 AND 255),
  element_type text NOT NULL CHECK (length(element_type) BETWEEN 1 AND 50),
  old_geometry jsonb,
  new_geometry jsonb,
  old_attributes jsonb,
  new_attributes jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (graveyard_id, version_number, edit_sequence),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graveyard_edit_log_graveyard_version_idx 
  ON graveyard_edit_log (graveyard_id, version_number, edit_sequence);

CREATE INDEX IF NOT EXISTS graveyard_edit_log_graveyard_element_idx 
  ON graveyard_edit_log (graveyard_id, element_id);

CREATE INDEX IF NOT EXISTS graveyard_edit_log_graveyard_user_idx 
  ON graveyard_edit_log (graveyard_id, user_id);

CREATE INDEX IF NOT EXISTS graveyard_edit_log_graveyard_time_idx 
  ON graveyard_edit_log (graveyard_id, created_at DESC);

ALTER TABLE graveyard_edit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_edit_log FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS edit_log_read ON graveyard_edit_log;
CREATE POLICY edit_log_read ON graveyard_edit_log FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS edit_log_insert ON graveyard_edit_log;
CREATE POLICY edit_log_insert ON graveyard_edit_log FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- ============================================================================
-- TABLE 3: Edit archive (historical record after checkpoints)
-- ============================================================================
-- After checkpoint, old edits are moved here to keep graveyard_edit_log bounded.
-- Full history remains queryable for undo/recovery/audit.
CREATE TABLE IF NOT EXISTS graveyard_edit_archive (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  edit_sequence integer NOT NULL CHECK (edit_sequence >= 1),
  user_id text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 255),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 100),
  element_id text NOT NULL CHECK (length(element_id) BETWEEN 1 AND 255),
  element_type text NOT NULL CHECK (length(element_type) BETWEEN 1 AND 50),
  old_geometry jsonb,
  new_geometry jsonb,
  old_attributes jsonb,
  new_attributes jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graveyard_edit_archive_graveyard_version_idx 
  ON graveyard_edit_archive (graveyard_id, version_number, edit_sequence);

CREATE INDEX IF NOT EXISTS graveyard_edit_archive_graveyard_element_idx 
  ON graveyard_edit_archive (graveyard_id, element_id);

CREATE INDEX IF NOT EXISTS graveyard_edit_archive_graveyard_user_idx 
  ON graveyard_edit_archive (graveyard_id, user_id);

ALTER TABLE graveyard_edit_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_edit_archive FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS edit_archive_read ON graveyard_edit_archive;
CREATE POLICY edit_archive_read ON graveyard_edit_archive FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS edit_archive_insert ON graveyard_edit_archive;
CREATE POLICY edit_archive_insert ON graveyard_edit_archive FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- ============================================================================
-- TABLE 4: Publication snapshots (frozen snapshots for end-users)
-- ============================================================================
-- When publishing, freeze current working copy state (base + replay edits).
-- Both SVG and PNG stored for instant load.
-- No log replay needed - this is the final rendered state.
CREATE TABLE IF NOT EXISTS graveyard_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  published_by text NOT NULL CHECK (length(published_by) BETWEEN 1 AND 255),
  svg_snapshot text NOT NULL CHECK (length(svg_snapshot) BETWEEN 1 AND 6291456),
  png_snapshot bytea,
  metadata jsonb,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graveyard_publications_graveyard_idx 
  ON graveyard_publications (graveyard_id, published_at DESC);

ALTER TABLE graveyard_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_publications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS publications_read ON graveyard_publications;
CREATE POLICY publications_read ON graveyard_publications FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS publications_insert ON graveyard_publications;
CREATE POLICY publications_insert ON graveyard_publications FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- ============================================================================
-- Updates to existing tables
-- ============================================================================

-- Add columns to map_working_copies for event sourcing integration
ALTER TABLE map_working_copies ADD COLUMN IF NOT EXISTS current_version_number integer 
  CHECK (current_version_number IS NULL OR current_version_number >= 1);

ALTER TABLE map_working_copies ADD COLUMN IF NOT EXISTS last_checkpoint_at timestamptz;

ALTER TABLE map_working_copies ADD COLUMN IF NOT EXISTS edit_count integer NOT NULL DEFAULT 0;

-- Add event sourcing tracking to map_versions
ALTER TABLE map_versions ADD COLUMN IF NOT EXISTS archived_from_version_number integer 
  CHECK (archived_from_version_number IS NULL OR archived_from_version_number >= 1);

-- ============================================================================
-- Comments documenting the architecture
-- ============================================================================

COMMENT ON TABLE graveyard_svg_versions IS 'Base SVG snapshots (checkpoints). Immutable versions used as base for replaying edit log. Created periodically (every 20 edits).';
COMMENT ON TABLE graveyard_edit_log IS 'Append-only action log. Every atomic change captured with who/what/when/old/new. After checkpoints, old entries archived to graveyard_edit_archive.';
COMMENT ON TABLE graveyard_edit_archive IS 'Historical archive of old edits after checkpoints. Enables undo/recovery across old versions.';
COMMENT ON TABLE graveyard_publications IS 'Frozen snapshots (SVG + PNG) for end-users. Contains complete state at publication time. No log replay needed.';
