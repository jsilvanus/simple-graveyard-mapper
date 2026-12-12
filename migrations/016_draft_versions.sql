-- 016_draft_versions: Add support for draft map versions
-- 
-- Separates draft versions from published versions. Each graveyard can have
-- multiple draft snapshots before publishing. Only one version at a time can
-- be published as the official version.
-- 
-- Changes:
-- 1. Create map_drafts table as the new primary storage for draft versions
-- 2. Add columns to map_versions for draft linking and metadata
-- 3. Add columns to map_working_copies for draft tracking

-- Create map_drafts table: append-only storage for draft versions
-- Drafts can be published later or discarded without affecting the published history
CREATE TABLE IF NOT EXISTS map_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  draft_no integer NOT NULL CHECK (draft_no >= 1),
  svg text NOT NULL CHECK (length(svg) BETWEEN 1 AND 6291456),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (graveyard_id, draft_no),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS map_drafts_graveyard_idx ON map_drafts (graveyard_id, draft_no DESC);

ALTER TABLE map_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE map_drafts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS drafts_read ON map_drafts;
CREATE POLICY drafts_read ON map_drafts FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS drafts_append ON map_drafts;
CREATE POLICY drafts_append ON map_drafts FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- Add column to map_working_copies to track which draft it's based on (if any)
ALTER TABLE map_working_copies ADD COLUMN IF NOT EXISTS based_on_draft_no integer CHECK (based_on_draft_no IS NULL OR based_on_draft_no >= 1);

-- Add column to map_versions to link published version to source draft (if published from draft)
ALTER TABLE map_versions ADD COLUMN IF NOT EXISTS published_from_draft_no integer CHECK (published_from_draft_no IS NULL OR published_from_draft_no >= 1);

