-- Decisions on an AI mapping run's suggestions (accepted, rejected or undecided), kept with
-- the run so that a reload, or another device, does not turn decided rows back into waiting ones.
-- Keyed by suggestion id. A row accepted here is only accepted in the editor's draft once it is
-- also in the draft; the editor reads this list to tell the two apart.

ALTER TABLE ai_mapping_runs
  ADD COLUMN IF NOT EXISTS decisions jsonb NOT NULL DEFAULT '{}'::jsonb;
