# Task: Apply Workflow Simplification (Separate from PR #65)

## Context

**PR #65** (https://github.com/jsilvanus/simple-graveyard-mapper/pull/65) contains version display, UI toggle, and grave line editing features.

**Workflow edit NOT included in PR #65** due to GitHub App permissions restrictions on workflow file modifications.

## Task: Apply Workflow Simplification

**Repository**: https://github.com/jsilvanus/simple-graveyard-mapper

**Branch to create from**: `main`

**What to do**:

Modify `.github/workflows/publish-image.yml` to remove the smoke test job and simplify the publish workflow:

1. Add `packages: write` to permissions (required for GHCR push)
2. Remove entire `smoke:` job (lines with postgres service, docker build/run, health checks, migration tests)
3. Keep only the publish job that builds and pushes to GHCR

**Key changes**:

- Add permission: `packages: write`
- Delete ~65 lines of smoke test job code
- Resulting file should have just the publish job

**Reference commit** (locally available, cannot push due to permissions):

```
Commit: 04e41ff0620616646e98418876ad0dee236f4559
Message: ci: remove smoke test from publish workflow - build image directly
```

**Why this matters**:

- Smoke test takes ~20 minutes and duplicates what integration tests cover
- Direct publish to GHCR is faster feedback loop
- Aligns with deployment workflow efficiency

**After editing**:

1. Commit with message:

   ```
   ci: remove smoke test from publish workflow - build image directly

   Remove smoke test job that duplicates integration test coverage.
   Publish workflow now builds and pushes directly to GHCR.

   - Add packages: write permission
   - Remove 65-line smoke test job
   - Keep only publish job
   ```

2. Push to new branch: `ci/simplify-publish-workflow`

3. Create PR to `main`

**GitHub App Permission Note**:
If you encounter "refusing to allow a GitHub App to create or update workflow without workflows permission", you may need to:

- Use a personal access token with workflow scope
- Or contact repo admin to grant the GitHub App `workflows` permission

---

**Status**: Ready for another agent to implement
**Difficulty**: Easy (straightforward file deletion/editing)
**Estimated time**: 10 minutes
