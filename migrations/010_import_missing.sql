-- 010_import_missing (P12d): graves in scope of an import that the file does
-- not contain. Staff decide per grave: keep, hide or remove. Rows are deleted
-- with their run (on commit, discard or expiry). possible_change_name holds a
-- name from the file, so it is personal data and is never written to audit.

CREATE TABLE IF NOT EXISTS import_missing (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES import_runs (id) ON DELETE CASCADE,
  grave_id uuid NOT NULL REFERENCES graves (id) ON DELETE CASCADE,
  decision text CHECK (decision IN ('keep', 'hide', 'remove')),
  possible_change_name text CHECK (length(possible_change_name) BETWEEN 1 AND 200),
  PRIMARY KEY (run_id, grave_id)
);

ALTER TABLE import_missing ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_missing FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_missing_tenant ON import_missing;
CREATE POLICY import_missing_tenant ON import_missing FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- P12d adds the `full` import type (the file is the complete register).
ALTER TABLE import_runs DROP CONSTRAINT IF EXISTS import_runs_type_check;
ALTER TABLE import_runs ADD CONSTRAINT import_runs_type_check
  CHECK (type IN ('additive', 'replacing', 'full'));
