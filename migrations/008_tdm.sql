-- 008_tdm: text and data mining (TDM) reservation settings per tenant (P12).
--
-- Every value is tenant configuration, edited by the tenant admin (or a platform
-- admin) through PATCH /api/admin/t/:tenant/settings. All columns are nullable:
-- NULL means "use the generic default" (src/web/shared/i18n/fi.js). There is no
-- instance-level fallback. The machine-readable reservation (tdm-reservation: 1)
-- is always on and is not a column.
--
-- tenant_rights() and tdm_tenant_index() are the only public readers. Both are
-- SECURITY DEFINER and return only what the public responses already expose.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS rights_holder_name text
    CHECK (rights_holder_name IS NULL OR length(btrim(rights_holder_name)) BETWEEN 1 AND 200),
  ADD COLUMN IF NOT EXISTS rights_holder_email text
    CHECK (rights_holder_email IS NULL OR (
      length(rights_holder_email) BETWEEN 3 AND 254
      AND rights_holder_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
    )),
  ADD COLUMN IF NOT EXISTS tdm_policy_url text
    CHECK (tdm_policy_url IS NULL OR (
      length(tdm_policy_url) <= 2000 AND tdm_policy_url ~ '^https://[^[:space:]]+$'
    )),
  ADD COLUMN IF NOT EXISTS grave_data_notice text
    CHECK (grave_data_notice IS NULL OR length(grave_data_notice) BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS grave_data_request text
    CHECK (grave_data_request IS NULL OR length(grave_data_request) BETWEEN 1 AND 1000);

-- The rights texts and contact of one tenant, looked up by slug. Like
-- resolve_graveyard(), it sets the lookup setting so the tenant row is readable
-- and clears it again before returning.
CREATE OR REPLACE FUNCTION tenant_rights(p_tenant_slug text)
RETURNS TABLE (
  tenant_slug text,
  tenant_name text,
  rights_holder_name text,
  rights_holder_email text,
  tdm_policy_url text,
  grave_data_notice text,
  grave_data_request text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.lookup_slug', p_tenant_slug, true);
  RETURN QUERY
    SELECT t.slug, t.name, t.rights_holder_name, t.rights_holder_email, t.tdm_policy_url,
           t.grave_data_notice, t.grave_data_request
    FROM tenants t
    WHERE t.slug = p_tenant_slug;
  PERFORM set_config('app.lookup_slug', '', true);
  RETURN;
END;
$$;

-- Every tenant slug with its custom policy URL (NULL when none), for the
-- generated /.well-known/tdmrep.json. Reads all tenants, so it runs with the
-- platform-admin setting, and clears it before returning.
CREATE OR REPLACE FUNCTION tdm_tenant_index()
RETURNS TABLE (tenant_slug text, tdm_policy_url text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.platform_admin', 'true', true);
  RETURN QUERY
    SELECT t.slug, t.tdm_policy_url FROM tenants t ORDER BY t.slug;
  PERFORM set_config('app.platform_admin', '', true);
  RETURN;
END;
$$;
