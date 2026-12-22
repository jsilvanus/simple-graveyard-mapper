-- 022_tileset_source_hash: remember the SHA-256 of the uploaded .sigma file, so the
-- same file is not stored twice. Tilesets uploaded before this have no hash and
-- are never matched.

ALTER TABLE background_tilesets ADD COLUMN IF NOT EXISTS source_sha256 text;

CREATE INDEX IF NOT EXISTS background_tilesets_source_idx
  ON background_tilesets (graveyard_id, source_sha256)
  WHERE source_sha256 IS NOT NULL;
