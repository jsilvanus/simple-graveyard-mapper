-- 001_init: tenants, graveyards and row-level security.
--
-- Tenant context is set per transaction by src/server/db/withTenant.js:
--   app.tenant_id    the tenant the request acts for (all tenant-owned rows)
--   app.lookup_slug  a tenant slug being resolved for a public lookup
-- Without either setting, the policies return no rows.

CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_lookup_slug() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.lookup_slug', true), '') $$;

CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS graveyards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug)
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

-- Reads: the tenant's own row, or the row whose slug is being looked up.
DROP POLICY IF EXISTS tenants_select ON tenants;
CREATE POLICY tenants_select ON tenants FOR SELECT
  USING (id = app_tenant_id() OR slug = app_lookup_slug());

-- Creating a tenant is a platform operation (CLI or platform admin). The policy
-- is WITH CHECK (true) on purpose: only the app limits creation to platform
-- admins (requirePlatformAdmin); the database cannot tell who is platform admin.
-- The RETURNING clause is still checked by tenants_select via the lookup slug.
DROP POLICY IF EXISTS tenants_insert ON tenants;
CREATE POLICY tenants_insert ON tenants FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS tenants_update ON tenants;
CREATE POLICY tenants_update ON tenants FOR UPDATE
  USING (id = app_tenant_id())
  WITH CHECK (id = app_tenant_id());

DROP POLICY IF EXISTS tenants_delete ON tenants;
CREATE POLICY tenants_delete ON tenants FOR DELETE
  USING (id = app_tenant_id());

ALTER TABLE graveyards ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyards FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS graveyards_tenant ON graveyards;
CREATE POLICY graveyards_tenant ON graveyards FOR ALL
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());

-- Public lookup: graveyards of the tenant whose slug is being looked up.
DROP POLICY IF EXISTS graveyards_lookup ON graveyards;
CREATE POLICY graveyards_lookup ON graveyards FOR SELECT
  USING (tenant_id IN (SELECT t.id FROM tenants t WHERE t.slug = app_lookup_slug()));

-- Public, unauthenticated resolution of a tenant slug and graveyard slug.
-- Runs as the owner (SECURITY DEFINER) so the lookup policies above apply to it.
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
END;
$$;
