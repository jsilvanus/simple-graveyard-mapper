-- 007_requests: owner hide requests and error reports (P10). Tenant-owned, RLS
-- enabled and forced like every other tenant table.
--
-- Personal data: contact_email, contact_phone and staff_note are owner data.
-- They are cleared CONTACT_RETENTION_DAYS after the request is closed (see
-- src/server/jobs/retention.js); contact_cleared_at records when. Contact data
-- never reaches a public response or audit_events.

CREATE TABLE IF NOT EXISTS hide_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  grave_code text NOT NULL CHECK (length(grave_code) BETWEEN 1 AND 60),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  contact_email text CHECK (length(contact_email) <= 254),
  contact_phone text CHECK (length(contact_phone) <= 30),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined')),
  verification text CHECK (verification IN (
    'verified_in_person', 'verified_by_phone', 'not_verified'
  )),
  staff_note text CHECK (length(staff_note) <= 2000),
  handled_by text CHECK (length(handled_by) BETWEEN 1 AND 255),
  handled_at timestamptz,
  contact_cleared_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'open') = (handled_at IS NULL)),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS hide_requests_graveyard_idx
  ON hide_requests (graveyard_id, status, created_at);

CREATE TABLE IF NOT EXISTS error_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  grave_code text CHECK (grave_code IS NULL OR length(grave_code) BETWEEN 1 AND 60),
  location jsonb CHECK (location IS NULL OR jsonb_typeof(location) = 'object'),
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  contact_email text CHECK (length(contact_email) <= 254),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  staff_note text CHECK (length(staff_note) <= 2000),
  handled_by text CHECK (length(handled_by) BETWEEN 1 AND 255),
  handled_at timestamptz,
  contact_cleared_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'open') = (handled_at IS NULL)),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS error_reports_graveyard_idx
  ON error_reports (graveyard_id, status, created_at);

ALTER TABLE hide_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hide_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE error_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE error_reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS hide_requests_tenant ON hide_requests;
CREATE POLICY hide_requests_tenant ON hide_requests FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS error_reports_tenant ON error_reports;
CREATE POLICY error_reports_tenant ON error_reports FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
