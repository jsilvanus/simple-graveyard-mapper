-- Stored plan of a staged MCP run (src/server/ai/stagedRun.js). NULL for every older run,
-- which keeps the old path.
ALTER TABLE ai_mapping_runs ADD COLUMN IF NOT EXISTS plan_state jsonb;
