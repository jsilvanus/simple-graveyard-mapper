-- 009_mcp: public MCP server for grave search (P12c).
--
-- Tenant settings: mcp_enabled switches the tenant on for MCP clients, and
-- public_base_url is the https origin (optionally with a path) where the
-- tenant's public map is served on its own host. The host is unique, so
-- GET /m/:graveyard can find the tenant from the request host.
--
-- OAuth state has no user accounts behind it: a client is identified by a
-- client id (CIMD URL or server-minted), a grant records that someone accepted
-- the terms, and tokens and codes are stored only as SHA-256 hashes. No table
-- holds IP addresses, user agents or other personal data.

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS mcp_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS public_base_url text NULL
    CHECK (public_base_url IS NULL OR (
      length(public_base_url) <= 2000
      AND public_base_url ~ '^https://[a-z0-9.-]+(/[^?#[:space:]]*)?$'
    ));

CREATE UNIQUE INDEX IF NOT EXISTS tenants_public_host_key
  ON tenants ((substring(public_base_url FROM '^https://([^/]+)')));

-- The tenant whose public_base_url host equals p_host (lower-case), or none.
-- Returns only the slug, so the caller can then resolve the graveyard.
CREATE OR REPLACE FUNCTION tenant_by_public_host(p_host text)
RETURNS TABLE (tenant_slug text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM set_config('app.platform_admin', 'true', true);
  RETURN QUERY
    SELECT t.slug
    FROM tenants t
    WHERE t.public_base_url IS NOT NULL
      AND substring(t.public_base_url FROM '^https://([^/]+)') = lower(p_host);
  PERFORM set_config('app.platform_admin', '', true);
  RETURN;
END;
$$;

-- Registered clients: CIMD clients (client_id is an https URL, cached after
-- the document was fetched) and dynamically registered ones (server-minted id).
CREATE TABLE IF NOT EXISTS mcp_clients (
  client_id text PRIMARY KEY CHECK (length(client_id) BETWEEN 1 AND 2000),
  client_name text NOT NULL DEFAULT '' CHECK (length(client_name) <= 200),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 20),
  kind text NOT NULL CHECK (kind IN ('dcr', 'cimd')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One accepted consent. Revoking sets revoked_at and every token of the grant
-- stops working at once.
CREATE TABLE IF NOT EXISTS mcp_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL REFERENCES mcp_clients (client_id) ON DELETE CASCADE,
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 20),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS mcp_tokens (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL REFERENCES mcp_grants (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_tokens_grant_idx ON mcp_tokens (grant_id);
CREATE INDEX IF NOT EXISTS mcp_tokens_expiry_idx ON mcp_tokens (expires_at);

CREATE TABLE IF NOT EXISTS mcp_auth_codes (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  grant_id uuid NOT NULL REFERENCES mcp_grants (id) ON DELETE CASCADE,
  client_id text NOT NULL,
  redirect_uri text NOT NULL CHECK (length(redirect_uri) <= 2000),
  code_challenge text NOT NULL CHECK (length(code_challenge) BETWEEN 43 AND 128),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_auth_codes_expiry_idx ON mcp_auth_codes (expires_at);

-- A tenant admin's block of one grant: that client gets no access to this
-- tenant only. Tenant-owned, so row-level security applies.
CREATE TABLE IF NOT EXISTS mcp_tenant_blocks (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  grant_id uuid NOT NULL REFERENCES mcp_grants (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, grant_id)
);

-- Counts only: calls per grant, tenant and day, for the tenant's usage view.
CREATE TABLE IF NOT EXISTS mcp_usage (
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  grant_id uuid NOT NULL REFERENCES mcp_grants (id) ON DELETE CASCADE,
  day date NOT NULL,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  PRIMARY KEY (tenant_id, grant_id, day)
);

ALTER TABLE mcp_tenant_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tenant_blocks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_tenant_blocks_tenant ON mcp_tenant_blocks;
CREATE POLICY mcp_tenant_blocks_tenant ON mcp_tenant_blocks FOR ALL
  USING (tenant_id = app_tenant_id() OR app_platform_admin())
  WITH CHECK (tenant_id = app_tenant_id());

ALTER TABLE mcp_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_usage FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mcp_usage_tenant ON mcp_usage;
CREATE POLICY mcp_usage_tenant ON mcp_usage FOR ALL
  USING (tenant_id = app_tenant_id() OR app_platform_admin())
  WITH CHECK (tenant_id = app_tenant_id());
