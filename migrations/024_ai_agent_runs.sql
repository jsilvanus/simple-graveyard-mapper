-- AI grave mapping by Claude Code or another agent. An agent run is worked crop by
-- crop by an agent that holds one key for that run; the server reads no image and
-- sends nothing to a model for it, so its costs are 0. Server runs are unchanged.

ALTER TABLE ai_mapping_runs
  ADD COLUMN IF NOT EXISTS executor text NOT NULL DEFAULT 'server'
    CHECK (executor IN ('server', 'agent')),
  ADD COLUMN IF NOT EXISTS agent_key_hash text,
  ADD COLUMN IF NOT EXISTS agent_key_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS crops jsonb,
  ADD COLUMN IF NOT EXISTS crop_results jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS known_rows jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE ai_mapping_runs ALTER COLUMN effort DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_mapping_runs_agent_check') THEN
    ALTER TABLE ai_mapping_runs ADD CONSTRAINT ai_mapping_runs_agent_check CHECK (
      (
        -- Server runs never hold a key.
        (executor = 'server' AND agent_key_hash IS NULL AND agent_key_expires_at IS NULL)
        -- A running agent run holds its key until it ends.
        OR (executor = 'agent' AND status = 'running'
          AND agent_key_hash IS NOT NULL AND agent_key_expires_at IS NOT NULL)
        -- A finished agent run keeps its key until it expires, so the agent can still
        -- read that the run is finished; the key is then cleared.
        OR (executor = 'agent' AND status = 'done'
          AND (agent_key_hash IS NULL) = (agent_key_expires_at IS NULL))
        -- Any other ended agent run has no key.
        OR (executor = 'agent' AND status NOT IN ('running', 'done')
          AND agent_key_hash IS NULL AND agent_key_expires_at IS NULL)
      )
      -- Only agent runs have crops and no effort; server runs keep their effort.
      AND ((executor = 'agent') = (crops IS NOT NULL))
      AND ((executor = 'agent') = (effort IS NULL))
    );
  END IF;
END $$;
