# Collaborative Map Synchronization Plan

Implementation status:

- **Phase 1 (Presence and identity): implemented** - database-backed presence,
  heartbeat, leave cleanup, display names, and 30-second expiry.
- **Phase 2 (Live delivery): implemented** - map-scoped SSE events with polling
  fallback and reconnect behavior.
- **Phase 3 (Live map synchronization): implemented** - remote revisions are
  fetched and non-conflicting element changes merge into the local document;
  overlapping element changes retain the reload/keep-mine conflict flow.
- **Phase 4 (Collaboration UX): implemented** - display-name presence, tool/selection
  activity, remote element highlights, and synchronized/local/conflict/offline status.
- **Phase 5 (Hardening and profile presentation): implemented** - profile pictures
  from OIDC sessions, reusable hover/focus profile cards, history and presence avatars,
  presence expiry, migration coverage, and focused sync/profile tests.

## Goal

Let each map editor see who is currently editing, see other users' live changes, and
merge or safely resolve simultaneous edits without refreshing or overwriting work.

## Current state

- Autosave uses a per-map optimistic lock and returns a 409 conflict when a stale
  client saves.
- A 5-second poll detects a newer `updated_at` and shows a warning.
- The active-user panel polls edit history every 3 seconds.
- Edit history and the map working copy already contain `user_id`; session records
  contain display names.
- The panel node was not removed during editor teardown, so remounting could leave
  duplicate panels behind.

## Phase 1: Presence and identity

1. Add a short-lived presence heartbeat for the active graveyard, session ID, and
   display name.
2. Add presence rows or a presence table with tenant/graveyard/user/session,
   last_seen_at, expires_at, and last action.
3. Replace polling of edit history with one presence endpoint.
4. Remove stale presence on editor teardown and expire stale rows server-side.
5. Add server-returned display names to working-copy metadata and edit records.

## Phase 2: Live delivery

1. Deliver presence and edit events with Server-Sent Events or WebSockets.
2. Add map-level subscriptions after authentication and graveyard authorization.
3. Keep a polling fallback for reverse proxies and reconnect with backoff.
4. Broadcast only map revision changes and presence heartbeats, not SVG payloads.

## Phase 3: Live map synchronization

1. Track a client document revision and server revision.
2. On revision change, fetch the latest working copy and diff it from the client's
   last acknowledged document.
3. Apply non-conflicting remote edits through the existing SVG diff/replay engine.
4. Preserve local pending edits and keep them separate from server state.
5. Mark conflicting elements and retain the existing reload/keep-mine conflict flow.

## Phase 4: Collaboration UX

1. Show presence by display name with active/idle state and a timestamp.
2. Show which element or tool another user is editing.
3. Make remote element highlights automatic and expire after inactivity.
4. Add clear local-only, synchronized, conflict, offline, and reconnecting states.
5. Update or remove the reload warning only after the client acknowledges the new
   server revision.

## Phase 5: Hardening

1. Add database constraints and indexes for presence and event lookup.
2. Add integration tests for expiry, authorization, reconnect, and stale revision.
3. Add unit tests for diff merging and remote-state application.
4. Add browser tests for remount cleanup and two simultaneous editors.
5. Verify load, heartbeat, and broadcast behavior for multiple app instances.

## Acceptance criteria

- Navigating away and back leaves exactly one active-user panel.
- All active-user and warning displays use display names, never raw subjects/UUIDs.
- Users can see active users and presence changes without manual refresh.
- A map change appears to another authorized editor within the live transport's
  normal reconnect window.
- Local unsaved edits are not silently lost.
- Conflicting saves remain explicit and resolvable.
