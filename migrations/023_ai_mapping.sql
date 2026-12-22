-- AI grave mapping: a per-parish switch and the runs that ask Claude to read map rows.
-- A run keeps its cost and its suggestions; nothing here changes a map or a grave.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS ai_mapping_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS ai_mapping_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('running', 'done', 'stopped', 'failed', 'cancelled')),
  source_kind text NOT NULL CHECK (source_kind IN ('tileset', 'asset')),
  source_id uuid NOT NULL,
  rect jsonb NOT NULL,
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  effort text NOT NULL CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max')),
  prompt_version integer NOT NULL CHECK (prompt_version > 0),
  crop_px integer NOT NULL CHECK (crop_px > 0),
  crop_overlap_px integer NOT NULL CHECK (crop_overlap_px >= 0),
  crops_total integer NOT NULL CHECK (crops_total >= 0),
  crops_done integer NOT NULL DEFAULT 0 CHECK (crops_done >= 0),
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  estimated_usd numeric(10, 4) NOT NULL,
  reserved_usd numeric(10, 4) NOT NULL,
  cost_usd numeric(10, 4) NOT NULL DEFAULT 0,
  error_code text,
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

-- At most one running run per graveyard. The insert of a second one fails with 23505.
CREATE UNIQUE INDEX IF NOT EXISTS ai_mapping_runs_one_running_idx
  ON ai_mapping_runs (graveyard_id) WHERE status = 'running';

CREATE INDEX IF NOT EXISTS ai_mapping_runs_tenant_created_idx
  ON ai_mapping_runs (tenant_id, created_at);

ALTER TABLE ai_mapping_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_mapping_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_mapping_runs_tenant ON ai_mapping_runs;
CREATE POLICY ai_mapping_runs_tenant ON ai_mapping_runs FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
