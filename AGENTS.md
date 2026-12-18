# Sigma (Simple Graveyard Mapper) - Development Instructions for Agents

## CI Formatting (Required)

Before committing or handing off any change, run the formatter and apply it:

```bash
npm run format:write
npm run format
```

CI runs `npm run format` and will fail if changed files are not Prettier-formatted.

## Version Management (Semver)

**Location**: `src/web/admin/version.js`

The app uses semantic versioning. **Always update the version number on each change:**

- **PATCH** (0.x.Z): Bug fixes, performance improvements, minor UI tweaks
- **MINOR** (0.X.y): New features, significant improvements
- **MAJOR** (X.y.z): Breaking changes (rarely, only when necessary)

### Version Update Rules

1. Find the current version in `src/web/admin/version.js`:

   ```javascript
   export const APP_VERSION = '0.2.0';
   ```

2. Update it in the same file based on the type of change
3. Commit the version change as part of the feature/fix commit
4. The version automatically appears in the app header next to "Sigma ylläpito"

### Examples

- Fix a drawer scrolling bug → `0.1.0` → `0.1.1`
- Add grave line corner editing → `0.1.1` → `0.2.0`
- Optimize performance → `0.2.0` → `0.2.1`

---

## UI Top Bar Toggle Feature

The app now has a floating button at the top-center to show/hide:

- Header (Sigma ylläpito with version)
- Navigation bar (valitse hautausmaa links)

### How It Works

**Component**: `src/web/admin/components/Header.jsx`

- Shows app title, version, user info, language switcher, logout button
- Passes `uiHidden` state and `onUiToggle` callback

**Main App**: `src/web/admin/App.jsx`

- Manages `uiHidden` state
- Conditionally renders nav bar based on `uiHidden`

**Styling**: `src/web/admin/styles.css`

- `.ui-toggle-button`: Fixed floating button at top-center
- `.appbar .version-badge`: Styled version text in header
- Responsive design maintains functionality on mobile

### UI States

- **UI Visible** (default): Header + nav bar shown, button shows "▲"
- **UI Hidden**: Header + nav bar hidden, button shows "▼" (centered, always visible)

---

## Git Workflow

When making changes:

1. **For bug fixes**:

   ```bash
   git commit -m "fix: description of bug fix

   - Update version 0.x.Z → 0.x.(Z+1) in src/web/admin/version.js"
   ```

2. **For features**:

   ```bash
   git commit -m "feat: description of new feature

   - Update version 0.X.y → 0.(X+1).0 in src/web/admin/version.js"
   ```

3. **Example**:
   ```bash
   git commit -m "feat: add UI top bar toggle button

   - Add floating button at top-center to hide/show header and nav
   - Styled with accent color, smooth transitions
   - Updates version: 0.1.0 → 0.2.0"
   ```

---

## Testing Changes

After modifications:

1. Check that version appears in the header: "Sigma ylläpito v0.2.0"
2. Test the toggle button: click it to show/hide top bar
3. Verify button always stays visible and centered
4. Test on mobile to ensure responsive behavior

---

## Key Files

| File                                  | Purpose                                |
| ------------------------------------- | -------------------------------------- |
| `src/web/admin/version.js`            | Semver version constant                |
| `src/web/admin/components/Header.jsx` | Header component + toggle button       |
| `src/web/admin/App.jsx`               | Main app, UI state management          |
| `src/web/admin/styles.css`            | Styling for header, nav, toggle button |

---

**Last Updated**: 2024-12-13
