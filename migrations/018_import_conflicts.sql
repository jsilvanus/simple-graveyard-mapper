-- Migration: Import conflicts tracking for Phase 4 (Sigma import with merge modes)
-- Purpose: Track conflicts during import merges (conflict-aware mode)
--
-- Stores conflicts detected when importing .sigma files with conflict-aware merge.
-- Conflicts occur when both local and imported versions modify the same element.
-- User reviews and resolves conflicts via UI before final merge.

CREATE TABLE graveyard_import_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  graveyard_id UUID NOT NULL REFERENCES graveyards(id) ON DELETE CASCADE,
  import_session_id UUID NOT NULL,
  
  -- Conflict identification
  element_id TEXT NOT NULL,  -- SVG element ID (e.g., 'grave-123')
  element_type TEXT,  -- 'grave', 'section', 'row', etc.
  
  -- Local version (current map state)
  local_svg_before TEXT,  -- SVG before local edits
  local_svg_after TEXT,  -- SVG after local edits
  local_edits JSONB,  -- Edits made locally (from graveyard_edit_log)
  local_edited_at TIMESTAMPTZ,
  local_edited_by TEXT,
  
  -- Imported version (from .sigma file)
  imported_svg_before TEXT,  -- SVG in .sigma before edits
  imported_svg_after TEXT,  -- SVG after imported edits
  imported_edits JSONB,  -- Edits in .sigma file
  imported_edited_at TIMESTAMPTZ,
  imported_edited_by TEXT,
  
  -- Resolution
  status TEXT NOT NULL DEFAULT 'unresolved',  -- 'unresolved', 'resolved', 'skipped'
  resolution TEXT,  -- 'keep_local', 'take_imported', 'manual_edit'
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  manual_svg TEXT,  -- Custom SVG if resolution is manual_edit
  
  -- Audit
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_import_conflicts_graveyard ON graveyard_import_conflicts(graveyard_id);
CREATE INDEX idx_import_conflicts_session ON graveyard_import_conflicts(import_session_id);
CREATE INDEX idx_import_conflicts_status ON graveyard_import_conflicts(status);
CREATE INDEX idx_import_conflicts_element ON graveyard_import_conflicts(element_id);

-- Row-level security for import conflicts
ALTER TABLE graveyard_import_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_import_conflicts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_conflicts_read ON graveyard_import_conflicts;
CREATE POLICY import_conflicts_read ON graveyard_import_conflicts FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_conflicts_insert ON graveyard_import_conflicts;
CREATE POLICY import_conflicts_insert ON graveyard_import_conflicts FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_conflicts_update ON graveyard_import_conflicts;
CREATE POLICY import_conflicts_update ON graveyard_import_conflicts FOR UPDATE
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_conflicts_delete ON graveyard_import_conflicts;
CREATE POLICY import_conflicts_delete ON graveyard_import_conflicts FOR DELETE
  USING (tenant_id = app_tenant_id());

-- Import sessions table (tracks each import operation)
CREATE TABLE graveyard_import_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  graveyard_id UUID NOT NULL REFERENCES graveyards(id) ON DELETE CASCADE,
  
  -- Import metadata
  merge_mode TEXT NOT NULL,  -- 'fresh', 'additive', 'conflict-aware'
  background_strategy TEXT,  -- 'replace', 'merge', 'skip'
  
  -- Sigma file info
  sigma_filename TEXT,
  sigma_checksum TEXT,
  sigma_size_bytes BIGINT,
  
  -- Import progress
  status TEXT NOT NULL DEFAULT 'in_progress',  -- 'in_progress', 'completed', 'failed', 'pending_resolution'
  total_elements INTEGER,
  imported_elements INTEGER,
  conflicting_elements INTEGER,
  resolved_conflicts INTEGER,
  
  -- Timestamps
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  
  -- Error tracking
  error_message TEXT
);

CREATE INDEX idx_import_sessions_graveyard ON graveyard_import_sessions(graveyard_id);
CREATE INDEX idx_import_sessions_status ON graveyard_import_sessions(status);
CREATE INDEX idx_import_sessions_created_at ON graveyard_import_sessions(created_at DESC);

-- Row-level security for import sessions
ALTER TABLE graveyard_import_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_import_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_sessions_read ON graveyard_import_sessions;
CREATE POLICY import_sessions_read ON graveyard_import_sessions FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_sessions_insert ON graveyard_import_sessions;
CREATE POLICY import_sessions_insert ON graveyard_import_sessions FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_sessions_update ON graveyard_import_sessions;
CREATE POLICY import_sessions_update ON graveyard_import_sessions FOR UPDATE
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_sessions_delete ON graveyard_import_sessions;
CREATE POLICY import_sessions_delete ON graveyard_import_sessions FOR DELETE
  USING (tenant_id = app_tenant_id());

-- Audit trail for imports (in audit_log table)
-- Entries recorded with action: 'map.import' and details containing import_session_id
