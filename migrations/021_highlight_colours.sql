-- Default highlight colours of a graveyard's public map (section, grave line, grave).
-- Stored on the graveyard, not on a version, so changing them needs no publish.
ALTER TABLE graveyards
  ADD COLUMN IF NOT EXISTS highlight_colors jsonb NOT NULL DEFAULT '{}'::jsonb;
