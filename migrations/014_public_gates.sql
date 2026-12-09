-- 014_public_gates: per-tenant public password gate and embed control.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS public_gate_password_hash text,
  ADD COLUMN IF NOT EXISTS public_gate_allow_embed boolean NOT NULL DEFAULT true;

-- Public lookup of a tenant's gate settings by slug. Runs as owner
-- (SECURITY DEFINER) so RLS lookup policy applies and clears it before return.
CREATE OR REPLACE FUNCTION tenant_public_gate(p_tenant_slug text)
RETURNS TABLE (
  tenant_id uuid,
  tenant_slug text,
  tenant_name text,
  public_gate_password_hash text,
  public_gate_allow_embed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.lookup_slug', p_tenant_slug, true);
  RETURN QUERY
    SELECT t.id, t.slug, t.name, t.public_gate_password_hash, t.public_gate_allow_embed
    FROM tenants t
    WHERE t.slug = p_tenant_slug;
  PERFORM set_config('app.lookup_slug', '', true);
  RETURN;
END;
$$;
