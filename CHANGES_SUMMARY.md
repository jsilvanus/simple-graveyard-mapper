# Sigma (Simple Graveyard Mapper) - Recent Changes Summary

## Changes Made (Local Commits Ready to Push)

### 1. ✅ Drawer Scrolling Fix

**Commit**: `4f48000` - fix: enable scrolling in left and right editor drawers

- **Status**: Already committed and deployed
- **Change**: Added `overflow: auto` and flexbox layout to `.panel.drawer-panel`
- **Result**: Left and right editor panels now scroll when content overflows

### 2. ✅ Grave Line Polygon Corner Editability

**Commit**: `710dc5c` - test: add E2E test verifying grave line polygon corner editability

- **Status**: E2E test created to verify existing feature
- **Finding**: Grave line polygon corners ARE already editable
  - Select a grave line in the editor (Select tool, click on row)
  - Vertex handles appear at each corner (and edge midpoints)
  - Drag any handle to move that corner
  - Changes propagate to all grave positions automatically
- **Code**: Full vertex editing system implemented in `src/web/admin/editor/editor.js`

### 3. ✅ Version Display and UI Toggle Button (NEW)

**Commit**: `be2edc5` - feat: add version display and UI top bar toggle button

- **Version**: Updated from 0.1.0 → 0.2.0
- **Changes**:
  - Version (0.2.0) now displayed in header next to "Sigma ylläpito"
  - Floating toggle button at top-center to hide/show:
    - Header (Sigma ylläpito + version + user info)
    - Navigation bar (valitse hautausmaa links)
  - Button remains visible and centered when UI is hidden
  - Smooth animations and responsive design

### 4. ✅ Agent Instructions for Maintenance

**File**: `AGENTS.md` (newly created)

- Clear version management rules (semver: PATCH for fixes, MINOR for features)
- Instructions for maintaining version number on each change
- UI toggle feature documentation
- Git workflow examples

---

## Version Management

**Location**: `src/web/admin/version.js`

```javascript
export const APP_VERSION = '0.2.0';
```

**Rules for Future Changes**:

- PATCH (0.x.Z): Bug fixes, minor improvements → update Z
- MINOR (0.X.y): New features → update X, reset y to 0
- MAJOR (X.y.z): Breaking changes → update X, reset y and z to 0

---

## Files Modified

| File                                          | Type     | Change                                          |
| --------------------------------------------- | -------- | ----------------------------------------------- |
| `src/web/admin/version.js`                    | NEW      | Version constant                                |
| `src/web/admin/components/Header.jsx`         | MODIFIED | Add version badge and toggle button             |
| `src/web/admin/App.jsx`                       | MODIFIED | Add UI state management                         |
| `src/web/admin/styles.css`                    | MODIFIED | Add styling for version badge and toggle button |
| `AGENTS.md`                                   | NEW      | Development instructions for agents             |
| `e2e/admin/grave-line-corner-editing.spec.js` | NEW      | E2E test for feature verification               |

---

## How to Push Changes

The changes are ready to push to main, but require proper GitHub App permissions. Run:

```bash
git push origin main
```

This will trigger the CI workflow which will:

1. Run all tests (unit, integration, E2E)
2. Build and publish the Docker image to GHCR
3. Deploy to staging if tests pass

---

## Testing

To verify locally (without full setup):

1. Version appears in header: "Sigma ylläpito v0.2.0"
2. Click the floating button at top-center to toggle UI
3. When hidden, button shows "▼"; when visible, shows "▲"
4. Navigation bar hides/shows with the toggle
5. All existing features work as before

---

**Current Status**: ✅ All changes committed locally, ready for push
**Last Updated**: 2024-12-13
