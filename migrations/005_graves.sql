-- 005_graves: grave records, deny list, import adapter configuration and
-- import runs (P8). Every table is tenant-owned: RLS is enabled and forced.
--
-- Personal data in this migration: graves hold name, dates, code and status
-- only. import_rows holds the parsed rows of a dry run and is deleted when the
-- run is committed or discarded; dry runs that are never decided are discarded
-- by the importer after their expires_at.

CREATE TABLE IF NOT EXISTS import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  adapter text NOT NULL CHECK (adapter ~ '^[a-z0-9-]{1,40}$'),
  type text NOT NULL CHECK (type IN ('additive', 'replacing')),
  status text NOT NULL DEFAULT 'dry_run' CHECK (status IN ('dry_run', 'committed', 'discarded')),
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  plan jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 day'),
  decided_at timestamptz,
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS import_runs_graveyard_idx ON import_runs (graveyard_id, created_at DESC);

CREATE TABLE IF NOT EXISTS import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES import_runs (id) ON DELETE CASCADE,
  row_number integer NOT NULL CHECK (row_number >= 1),
  outcome text NOT NULL CHECK (outcome IN (
    'to_insert', 'existing', 'denied', 'duplicate', 'invalid'
  )),
  row jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS import_rows_run_idx ON import_rows (run_id, outcome, row_number);

CREATE TABLE IF NOT EXISTS import_adapter_config (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  adapter text NOT NULL CHECK (adapter ~ '^[a-z0-9-]{1,40}$'),
  config jsonb NOT NULL,
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 255),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (graveyard_id, adapter),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS graves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  grave_code text NOT NULL CHECK (length(grave_code) BETWEEN 1 AND 60),
  section text NOT NULL CHECK (section ~ '^[A-Za-z0-9]+$'),
  line integer NOT NULL CHECK (line >= 1),
  place integer NOT NULL CHECK (place >= 1),
  slot text CHECK (slot IN ('a', 'b')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  birth_date date,
  death_date date,
  birth_year integer CHECK (birth_year BETWEEN 1 AND 9999),
  death_year integer CHECK (death_year BETWEEN 1 AND 9999),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden')),
  import_run_id uuid REFERENCES import_runs (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (birth_date IS NOT NULL AND birth_year IS NOT NULL)),
  CHECK (NOT (death_date IS NOT NULL AND death_year IS NOT NULL)),
  UNIQUE (graveyard_id, grave_code, name),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS graves_code_idx ON graves (graveyard_id, grave_code);
CREATE INDEX IF NOT EXISTS graves_name_idx ON graves (graveyard_id, lower(name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS graves_line_idx ON graves (graveyard_id, section, line);

CREATE TABLE IF NOT EXISTS denied_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  grave_code text NOT NULL CHECK (length(grave_code) BETWEEN 1 AND 60),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (graveyard_id, grave_code),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
ALTER TABLE import_adapter_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_adapter_config FORCE ROW LEVEL SECURITY;
ALTER TABLE graves ENABLE ROW LEVEL SECURITY;
ALTER TABLE graves FORCE ROW LEVEL SECURITY;
ALTER TABLE denied_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE denied_codes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_runs_tenant ON import_runs;
CREATE POLICY import_runs_tenant ON import_runs FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_rows_tenant ON import_rows;
CREATE POLICY import_rows_tenant ON import_rows FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS import_config_tenant ON import_adapter_config;
CREATE POLICY import_config_tenant ON import_adapter_config FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS graves_tenant ON graves;
CREATE POLICY graves_tenant ON graves FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS denied_codes_tenant ON denied_codes;
CREATE POLICY denied_codes_tenant ON denied_codes FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
