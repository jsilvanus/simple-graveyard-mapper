-- 011_i18n: Swedish and English texts of the TDM notice (P12e).
--
-- The existing grave_data_notice and grave_data_request columns hold the
-- Finnish texts. These columns hold the same texts in Swedish (_sv) and English
-- (_en). All nullable: NULL means "use the Finnish text, then the generic default"
-- (src/server/tdm/notice.js, tenantText()). Same length rules as the Finnish ones.
--
-- tenant_rights() gains the four columns. The return type changes, so the function
-- is dropped and created again. It stays SECURITY DEFINER and returns only what the
-- public responses already expose.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS grave_data_notice_sv text
    CHECK (grave_data_notice_sv IS NULL OR length(grave_data_notice_sv) BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS grave_data_notice_en text
    CHECK (grave_data_notice_en IS NULL OR length(grave_data_notice_en) BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS grave_data_request_sv text
    CHECK (grave_data_request_sv IS NULL OR length(grave_data_request_sv) BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS grave_data_request_en text
    CHECK (grave_data_request_en IS NULL OR length(grave_data_request_en) BETWEEN 1 AND 1000);

DROP FUNCTION IF EXISTS tenant_rights(text);

CREATE FUNCTION tenant_rights(p_tenant_slug text)
RETURNS TABLE (
  tenant_slug text,
  tenant_name text,
  rights_holder_name text,
  rights_holder_email text,
  tdm_policy_url text,
  grave_data_notice text,
  grave_data_request text,
  grave_data_notice_sv text,
  grave_data_notice_en text,
  grave_data_request_sv text,
  grave_data_request_en text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.lookup_slug', p_tenant_slug, true);
  RETURN QUERY
    SELECT t.slug, t.name, t.rights_holder_name, t.rights_holder_email, t.tdm_policy_url,
           t.grave_data_notice, t.grave_data_request,
           t.grave_data_notice_sv, t.grave_data_notice_en,
           t.grave_data_request_sv, t.grave_data_request_en
    FROM tenants t
    WHERE t.slug = p_tenant_slug;
  PERFORM set_config('app.lookup_slug', '', true);
  RETURN;
END;
$$;
