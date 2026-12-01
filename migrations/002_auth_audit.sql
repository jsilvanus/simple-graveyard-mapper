-- 002_auth_audit: server-side sessions, per-graveyard grants, audit events and
-- the resolve_graveyard() lookup-slug fix (P3).
--
-- Settings used by policies (set per transaction, never by request input):
--   app.tenant_id       tenant context (tenant-owned rows)
--   app.lookup_slug     tenant slug being resolved for a public lookup
--   app.user_sub        OIDC subject (or local/dev subject) of the signed-in user
--   app.platform_admin  'true' inside platform-admin operations

CREATE OR REPLACE FUNCTION app_user_sub() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_sub', true), '') $$;

CREATE OR REPLACE FUNCTION app_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.platform_admin', true), '') = 'true' $$;

-- Platform admins may list every tenant (reads only; writes still need tenant context).
DROP POLICY IF EXISTS tenants_platform ON tenants;
CREATE POLICY tenants_platform ON tenants FOR SELECT
  USING (app_platform_admin());

-- Composite key so a grant can only point at a graveyard of its own tenant.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'graveyards_id_tenant_key') THEN
    ALTER TABLE graveyards ADD CONSTRAINT graveyards_id_tenant_key UNIQUE (id, tenant_id);
  END IF;
END
$$;

-- Server-side sessions. The cookie carries a random id; only its SHA-256 is stored.
-- Not tenant-owned and never returned by any route, so no RLS.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash text PRIMARY KEY CHECK (id_hash ~ '^[0-9a-f]{64}$'),
  user_sub text NOT NULL CHECK (length(user_sub) BETWEEN 1 AND 255),
  user_name text NOT NULL,
  auth_method text NOT NULL CHECK (auth_method IN ('oidc', 'local', 'dev')),
  platform_admin boolean NOT NULL DEFAULT false,
  group_rights jsonb NOT NULL DEFAULT '{}'::jsonb,
  id_token text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

-- Rights added for one user on one graveyard (additive to group rights).
CREATE TABLE IF NOT EXISTS graveyard_grants (
  tenant_id uuid NOT NULL,
  graveyard_id uuid NOT NULL,
  user_sub text NOT NULL CHECK (length(user_sub) BETWEEN 1 AND 255),
  rights text[] NOT NULL CHECK (
    cardinality(rights) > 0
    AND rights <@ ARRAY['view', 'map', 'import', 'graves', 'requests', 'admin']::text[]
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (graveyard_id, user_sub),
  FOREIGN KEY (graveyard_id, tenant_id) REFERENCES graveyards (id, tenant_id) ON DELETE CASCADE
);

ALTER TABLE graveyard_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_grants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS grants_tenant ON graveyard_grants;
CREATE POLICY grants_tenant ON graveyard_grants FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- A signed-in user may read their own grants (used to resolve their rights).
DROP POLICY IF EXISTS grants_self ON graveyard_grants;
CREATE POLICY grants_self ON graveyard_grants FOR SELECT
  USING (user_sub = app_user_sub());

-- Append-only audit trail. Only SELECT and INSERT policies exist, so the app
-- role cannot update or delete an audit row.
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  graveyard_id uuid,
  actor_sub text NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z]+(\.[a-z_]+)+$'),
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 500),
  before jsonb,
  after jsonb,
  correlation_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_events_tenant_at_idx ON audit_events (tenant_id, at DESC);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_read ON audit_events;
CREATE POLICY audit_read ON audit_events FOR SELECT
  USING (tenant_id = app_tenant_id());

DROP POLICY IF EXISTS audit_append ON audit_events;
CREATE POLICY audit_append ON audit_events FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id());

-- Lookup-slug fix (review finding on P1): clear app.lookup_slug once the rows
-- are produced, so a lookup inside a larger transaction cannot expose another
-- tenant's rows for the rest of that transaction.
CREATE OR REPLACE FUNCTION resolve_graveyard(p_tenant_slug text, p_graveyard_slug text)
RETURNS TABLE (
  tenant_id uuid,
  graveyard_id uuid,
  tenant_slug text,
  graveyard_slug text,
  graveyard_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.lookup_slug', p_tenant_slug, true);
  RETURN QUERY
    SELECT t.id, g.id, t.slug, g.slug, g.name
    FROM tenants t
    JOIN graveyards g ON g.tenant_id = t.id
    WHERE t.slug = p_tenant_slug AND g.slug = p_graveyard_slug;
  PERFORM set_config('app.lookup_slug', '', true);
  RETURN;
END;
$$;
