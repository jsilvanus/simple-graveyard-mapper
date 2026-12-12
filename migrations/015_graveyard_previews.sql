-- 015_graveyard_previews: B&W PNG raster preview of graveyards for public search/display.

CREATE TABLE IF NOT EXISTS graveyard_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  graveyard_id uuid NOT NULL,
  
  -- PNG image data (BYTEA)
  png_data bytea NOT NULL,
  
  -- Metadata
  width_px integer NOT NULL CHECK (width_px > 0),
  height_px integer NOT NULL CHECK (height_px > 0),
  file_size_bytes integer NOT NULL,
  generation_ms integer,  -- milliseconds to generate
  
  -- Versioning
  base_version_no integer,  -- matches map_published_versions.version_no
  svg_hash text,  -- SHA-256 hash of source SVG for cache validation
  
  -- Lifecycle
  generated_at timestamp NOT NULL DEFAULT now(),
  generated_by text,  -- user sub or 'system'
  expires_at timestamp,  -- optional expiration (1h for preview, NULL for published)
  is_published boolean NOT NULL DEFAULT false,  -- true = permanent map version
  
  -- Status tracking
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'generating', 'failed', 'stale')),
  error_message text,
  
  -- Indexes for query performance
  UNIQUE (tenant_id, graveyard_id),
  CONSTRAINT valid_png_signature CHECK (png_data IS NULL OR octet_length(png_data) > 8)
);

-- Tenant isolation via RLS
ALTER TABLE graveyard_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE graveyard_previews FORCE ROW LEVEL SECURITY;

CREATE POLICY "previews_tenant_access" ON graveyard_previews
  USING (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_graveyard_previews_graveyard_id
  ON graveyard_previews(graveyard_id);

CREATE INDEX IF NOT EXISTS idx_graveyard_previews_expires_at
  ON graveyard_previews(expires_at) WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS idx_graveyard_previews_generated_at
  ON graveyard_previews(generated_at DESC);

-- Helper function to check if a preview is stale
CREATE OR REPLACE FUNCTION is_preview_stale(p_preview_svg_hash text, p_current_svg_hash text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  RETURN p_preview_svg_hash IS DISTINCT FROM p_current_svg_hash;
END;
$$;

-- Trigger to clean up expired previews (runs daily via retention job)
CREATE OR REPLACE FUNCTION cleanup_expired_previews()
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM graveyard_previews
  WHERE expires_at IS NOT NULL AND expires_at < now();
  
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
