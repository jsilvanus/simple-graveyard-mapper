# Changelog

## 0.44.14

- Zoomed review, review fixes of 0.44.13: grave divisions start at the chosen start edge for every start (a start on edge 1 was drawn mirrored). A crop opened by its queue picks a row that is drawn there by overlap. Tapping a decided row keeps the highlight on the row the label names.

## 0.44.13

- Zoomed AI review, last items: Accept and Reject act on the row picked in an overlapping crop (a row in two crops is drawn in both). After a decision the highlighted row, its handles and its grave lines are those of the row shown next. Grave divisions follow the chosen ends of the row, not only the longer sides. e2e: a row in two overlapping crops.

## 0.44.12

- Zoomed AI review, second Opus review: a press on a corner starts the drag in the editor (as a map handle does), so a re-measure that finishes before the first move cannot move another corner. A dragged row is drawn only from its item, so its shape follows the item's order. Removed the unused nearest-corner helper.

## 0.44.11

- Zoomed AI review fixes after review: a handle sits on, and drags, the item's corner with the same index (no nearest-corner guess, so a drag longer than the row's thickness no longer jumps to a neighbour corner). The zoomed view redraws the picked row from its item every time a crop is shown. A row is matched to its item in an overlapping crop too. The start offers the sides for the chosen ends.

## 0.44.10

- Zoomed AI review follow-ups: a row is matched to its suggestion by its corners (within 6 px), not by the centre, so a neighbouring row is not picked. Changing the start clears the review reasons that came from the old start (it re-measures the row, and keeps the corners the person moved). The picture, the corner handles and the grave divisions follow the suggestion after a drag, a re-measure or a start change. The start offers only the two ends that fit the row's direction. A corner cannot be dragged, and the start cannot be changed, without edit rights. e2e: the corner that is dragged is the one that moves.

## 0.44.9

- Review fixes for the zoomed AI review: a corner handle moves the item's corner nearest to it, not the crop's index (a measured row can have its corners in another order). A drag stops as cancelled when the row, the crop or the view changes, or pointer capture is lost. Accept, reject and the start act on the row that was clicked. Grave divisions run across the row even when the start is unknown. The check stage reports when its cells do not fit the budget, so an unfinished run is marked incomplete.

## 0.44.8

- Test fix (graves-missing e2e): the check that the commit button is still disabled after "Säilytä kaikki" ran before the server had answered, and failed when the answer was quick. The test now waits for the decision response, then checks the enabled state (keep-all decides every missing grave). No change in the app.

## 0.44.7

- Finnish wording of the zoomed review's corner handle: "Kulman kahva: vedä kulma oikeaan kohtaan".

## 0.44.6

- The main editor's AI panel has next and previous suggestion buttons. Each selects the neighbouring suggestion and frames it on the map; the last is followed by the first.

## 0.44.5

- The zoomed AI review draws the grave divisions of the picked row: one line per grave edge, placed by the widths of its graves. The divisions use only the ratios of the widths, and the row is read from its start-oriented corners.

## 0.44.4

- The zoomed AI review shows and changes a row's starting end: a button cycles the side the first grave is on (left, top, right, bottom), and the row is measured again on that side, as after a corner drag. Unsaved until accepted, like the other decisions.

## 0.44.3

- The zoomed AI review moves a row's corners: drag a corner handle of the picked row with a mouse or a finger. The drag goes through the same path as the map's handles (measured again on release, cancelled and restored if cancelled), so the corners land in the unsaved draft the same way. Coordinates are converted between crop pixels, background pixels and map units, with round-trip tests. A row without a map item in its crop says so instead.

## 0.44.2

- Staged MCP runs use fewer images. Find images tile the section itself, not a grid over the whole map: a section of about 2400 x 1500 px takes 2 find images instead of 16 (about 36 images in all at a realistic ink density, down from 77). A run whose find images would use more than half the image budget is refused with "map it in smaller parts". A finished run that reached its image limit is marked incomplete, and says that the rest of the section was not read.

## 0.44.1

- Staged MCP runs: a row's wider image grows only a side the row reaches (the same test as a cut), so rounding no longer shrinks a crop. Rows are matched across the row, so a tilted neighbour keeps its own count. The check stage stops at the images left. An older finished run refuses a new answer. The review shows staged runs at phone width (e2e).

## 0.44.0

- AI review view for staged runs: find crops show how many marks they have, and their rough marks are not drawn as rows; a row the model cut at an image edge is dotted and says so; a row read in parts is marked in the suggestion list. Round limits are kept per row, which also fixes a NaN key that shared one counter in 0.43.3. A wider image is never requested twice.

## 0.43.4

- Staged MCP runs: the wider-round limit is counted per row by its centre (nearest record within half the row's short side), not by a cell key. Fixes a key that was NaN for every row in 0.43.3, which let one row's rounds stop all rows.

## 0.43.3

- Staged MCP runs: wider-round counters are keyed by row position, so renumbering at a merge no longer moves them. The check stage tiles only where ink is left, so it no longer takes seconds under the run's row lock. A run that finishes on blank images returns its stage, next step and editor link.

## 0.43.2

- Staged MCP runs: an empty find or read batch moves on to the next stage, so a run no longer ends before the check stage. A retried final answer gets the stored answer back. Known rows are drawn at the image's scale. Instructions say an image takes one answer.

## 0.43.1

- MCP runs refuse to start when the section's background file is missing on the server, and say how to add it. A map picture too large for one overview image is refused at start with a clear message.

## 0.43.0

- **MCP runs go in stages, and every row is read whole**: a new run starts with find images that show roughly where the rows are; read images then cut each row whole, with a margin; a check pass covers any ink not yet read; a row still cut gets a wider image, up to three times. Every answer says the stage and what the AI does next. `images_total` is now `images_total_estimate`, and the total is final only when the run says so. A repeated answer changes nothing. A row joined from pieces is marked as read in parts. Older runs keep the old path. Migration 026 (run plan, nullable).

## 0.42.5

- **Merge rules for whole rows (internal, not used yet)**: find rows never become suggestions; a row joined from pieces is marked as read in parts; cut pieces can wait for the last pass; rows centred outside the section are dropped. Old runs merge as before. No migration, no new settings.

## 0.42.4

- **Scaled crops and planned images (internal, not used yet)**: a crop can be sent at a scale, and a planned image is rendered within the MCP byte limit or reported as too large, so its rows can be split. Nothing changes for users yet. No migration, no new settings.

## 0.42.3

- **CI keeps failure evidence (no app change)**: a failed e2e test in CI now keeps its trace and screenshot as a workflow artifact, so a failure can be read afterwards. No migration, no new settings.

## 0.42.2

- **Planner for whole rows (internal, not used yet)**: the planning rules for MCP runs in which every grave row is read whole in one image. Nothing changes for users yet. No migration, no new settings.

## 0.42.1

- **Unfinished drawing survives leaving the editor**: the stored drawing was deleted by a redraw that ran while the map was still loading, before it was read back, so it was lost at random. Nothing is written or removed until the stored drawing has been read. No migration, no new settings.

## 0.42.0

- **Zoomed review decides too**: accept and reject a row in the zoomed view, with the same functions as the list, so the list, the map and the saved decisions follow. Previous and next row move across crops, wrap round, and show how many rows still wait for a decision. Rows are ordered by the crop their centre lies in. No migration, no new settings.

## 0.41.0

- **Decisions survive a reload**: accepting, rejecting or accepting clear in the AI suggestions is saved with the run. After a reload a rejected row stays out. A row accepted earlier that is not on the map now (its draft was not saved) comes back as waiting. If a decision cannot be saved, the editor says so. Uses the run decisions API of 0.40.0. No migration beyond 025, no new settings.

## 0.40.0

- **Decisions are kept with the AI run**: a suggestion accepted, rejected or undecided is stored with its run (new `decisions` column, migration 025), so a reload or another device does not turn decided rows back into waiting ones. API: `GET` and `PUT` `.../ai-mapping/runs/:id/decisions`. The editor uses it in the next release. Undecided is `null`; a key not sent is unchanged.

## 0.39.1

- Tests only: browser tests at phone width for the duplicate flows of AI suggestions (both marked and kept out of "accept clear", keep both, reject one). No change in the app. No migration, no new settings.

## 0.39.0

- **Likely duplicates are marked, not dropped**: a suggestion that covers more than half of another is kept and marked "Probably the same row as ... Keep one or both." A partial overlap of 15 to 50 % with a similar tilt is marked "Possibly". Marked suggestions are not in "accept clear". The summary shows the detections and the probable unique rows. In the zoomed review, rows that another crop also sees are marked the same way, with a dashed outline. No migration, no new settings.

## 0.38.0

- **Zoomed review of an AI run**: "Tarkastele suurennettuna" in the suggestions panel opens a view apart from the map. It lists the crops of the run in order, with what the model found in each (rows, none, or not read), and draws each crop's rows over its image, so the rows can be checked against the imagery crop by crop. Tapping a row selects it. It works on a phone. Accepting and editing stay in the suggestion list. Runs started before this version show the crops too, since their crops are planned again from the stored area. No migration, no new settings.

## 0.37.0

- **Map images the AI can work from** (MCP): a mapping run is now cut into images of 640 px instead of 1092 px, with everything outside the section left white, and starts with an overview that numbers them. Before, a dense image could not be fitted into the tool result and was refused as "too detailed". A long row seen in several images comes out as one row, with its count from the printed grave numbers. No migration, no new settings.

## 0.36.0

- **Import brings the background**: the import dialog has a choice for the vector data and one for the background, each with "don't import". A `.sigma` with background tiles is stored like an upload under "Taustakuvat" (same limits) and added to the map, or replaces the background when that is chosen. A part the file does not hold is shown as missing. Importing the drawing never changes the background, also with "Tuore". The former background choice had no effect.

## 0.35.2

- **MCP says why there is nothing to see**: an empty list from `list_tenants`, `list_graveyards` or `mapping_list_areas` carries a `note` that says what to switch on, and so does a map with no background or section; a missing background says where to add it, since a map import does not bring one. A mapping call on a sign-in without group memberships says to connect again, where it used to say that the tool was not found. "This graveyard is not available for mapping." now says to use the ids from `mapping_list_areas`, not the display name.

- **Adding a background to a map without a background layer**: a "Tuore" import of a `.sigma` whose map held only some layers left the others out, and adding a background then failed with "element not found: background". The editor now creates the missing layers when it opens a map, and a fresh import saves them.

## 0.35.1

### Fixed

- A `.sigma` import, conflict resolution or export replies only after its database transaction has committed, so a reply can no longer arrive before the change is saved, or report a change that was rolled back.

## 0.35.0

- **AI grave mapping over MCP**: someone with the `map` right on a graveyard can map it from an AI app connected to `/mcp`, signed in through Tunnus: "Map section 4". Six `mapping_*` tools list the areas, start a run on a section, give its images, take the suggested rows, and show or cancel the run. The suggestions are reviewed in the map editor as before; nothing changes the map. The right is checked on every call, and the parish needs both MCP search and AI mapping switched on. Agent accounts may map by the groups in their own token. Needs the web sign-in and MCP on the same OIDC issuer; no new setting and no migration. A mapper who connected earlier disconnects and connects again. See `docs/mcp.md`, "Mapping".

## 0.34.6

- **Internal refactor, no change in behaviour**: the rights check of a graveyard (`rightsFor`), the agent run's creation (`createAgentRun`) and the run's cancel (`cancelRunRecord`) are shared functions used by the routes. The rule texts shared by the agent's text (`src/server/ai/instructionRules.js`) and the area's rectangle arithmetic (`src/web/shared/aiRect.js`) are shared modules. The agent's text is unchanged byte for byte.

## 0.34.1

- **Import into a graveyard with nothing saved**: `POST …/import` no longer answers 404 "Map not found" when the graveyard has no working copy. The import uses the empty map, as `GET …/map/working` shows it. An additive import then takes the file's view box, and a layer the empty map lacks is created so that no element of the file is dropped. A saved map keeps its view box and imports behave as before.

## 0.30.1

- **Grave direction and numbering per polygon**: a row's numbering no longer changes when its start is moved. Flip, the rotate button and the number button on the old end, and any number of steps, keep every grave line where it was and turn the numbers round; missing stored ends are read from the shape. A new row starts at its left (top) end whichever corner the drawing began at. A row drawn as several pieces numbers each piece from its own first place (`data-place-from`): the grave panel, the overlay, the start icon and the published search (`locate`) all use those places, so place 7 of a second piece is found in that piece. The layout is shared code (`src/shared/svg/graveLayout.js`, `rowGraves`, `placeRange`). Existing maps need no change; rows drawn before this version keep their stored starts.

## 0.29.0

- **Magic wand drag and AI rows: a new corner finder**: the tool that finds a row's four corners inside a rough rectangle now scores whole row outlines (two long lines, dividers at grave spacing, ends) instead of finding each side alone. It works at any angle and for two rows back to back, copes with faded print and missing dividers, and uses the AI's grave count for suggested rows. On 16 hand-drawn rows kept aside for the test, 93 % of simulated drags were within 10 px (13 % before). Confident answers more than 10 px off fell from 72 % to 2 %. The corners are still always a suggestion to check. See `docs/corner-finder.md`.

## 0.28.1

- **Agent and AI rows, C7 (found corners are always a suggestion to check)**: the corner finder's `confident` result never makes corners certain: on 49 hand-drawn rows only 4 of the 12 confident rows were within 10 px. `chooseOutline` still decides which outline a row starts with (the AI's outline stands; the finder's only when confident and every corner is within the tolerance), but it now says `ai` or `finder` instead of a certainty flag. The reason `corners_uncertain` is removed. Every suggestion card shows a neutral line about the corners (fi "Tarkista kulmat kartalta.", sv and en likewise); a finder outline says it was fitted to the lines in the image. A row without remarks no longer shows a "ready" badge or a green-blue mark. The bulk button says the person has checked the corners ("Olen tarkistanut kulmat: hyväksy rivit, joissa ei ole huomautuksia (n)") and is hidden when no row is clear. The magic wand's proposal always shows the banner "Kulmat ovat ehdotus. Tarkista ne ennen tallennusta." The API prompt and the agent's answer format are unchanged.

## 0.28.0

- **Agent reading, C5 (a missing map image is not a blank crop)**: when a map image of an area is not in storage, the crop is no longer drawn white and recorded as blank, which could finish a whole run with no rows. The agent's crop request answers `409` with `background_missing`; the crop is not recorded, the run stays open, and the agent stops and tells the person, who can cancel the run. An API run ends as `failed` with `background_missing`, sends nothing for that crop and books no cost. The editor says that the map image file is missing (fi, sv, en). An area with no tile at all in the map still reads as white. The agent text says what to do on a 409, and that a run in which every crop was blank is unusual and should be said in the summary. C6 (text after the trial B): a row is reported in every crop where it meets the two-cell rule and the server joins the pieces; one rule for partial rows, with rows cut along their length left out; `number_low`/`number_high` use whole cells only; corners may be fitted to the pixels; a known row is skipped when it covers more than about half of the row seen, and a misplaced one is named, not redrawn; the folder is `sigma-crops`. The API prompt's shared rules changed too (same PROMPT_VERSION 2).

## 0.27.0

- **Agent reading, C4 (after a trial with a real agent)**: the instructions for Claude Code or another agent now skip a known row when its outline overlaps a known one by more than about half, or when it lies on the same strip with the same label nearby, and name a clearly misplaced known outline in the summary. Cut-off rows report only the visible part, with at least two whole cells and four sides; a row whose end line lies on the image edge is not cut off. A label is null when it is not printed in that image; a Roman label from I to XXXIX with an optional letter is accepted (one definition for the server and the editor). The first end of a leaning row (up to 45 degrees) is left or right. The merge keeps the label of a sighting when the winner has none. The agent gets a short Pillow script that draws the corners and enlarges the row ends; its files go with the scratch folder. The API prompt keeps version 2, with the shared rules changed.

## 0.26.0

- **AI grave mapping with Claude Code or another agent**: a parish can give an area to Claude Code (or another agent with a shell that can view images) instead of the server. The editor shows "Anna Claude Codelle" and a text with the instructions and a key for that one run, valid for 24 hours; the agent reads one crop image at a time and posts the rows it sees. The server merges them as for a server run and the suggestions are shown for review. The agent never changes the map. No server key is needed, the run costs nothing in Sigma, and the rows already on the map in the area are sent to the agent without names. Earlier suggestions of the graveyard are listed in the panel. The admin switch works without a server key. See `docs/ai-mapping.md`.
- **AI row suggestions: four corners**: a row is four corners, not an upright box and an angle. Rows that lean (about 1 degree is common, some 8 to 40) and rows whose long sides are not parallel are read as they are drawn. The answer of an agent or the API, the suggestion, and the known rows of a run all use corners. Rows whose corners leave the crop, are not convex or are too thin are dropped with a reason, which an agent's answer reports. The suggestion's rough outline is the row's four corners; the corner finder's corners are used only when it is confident and close to them, otherwise the row is marked for checking. The API prompt is version 2. There are no earlier runs to keep.
- Merging of crops works on the four corners: two cut-off pieces of a leaning row join into one row that follows its lean, and parallel neighbours that share a long side stay apart.
- Known rows on the map are sent as their outlines (up to 24 points) instead of boxes, so a leaning row on the map is not matched by a box it does not fill.
- Migration `024_ai_agent_runs.sql` adds the agent columns to `ai_mapping_runs`.

## 0.25.1

- **Editor: AI row suggestions, corners**: a corner dragged on a suggested row is kept. The row is measured again after the drag, and a measurement that finishes late, or a recount while the row is measured, no longer puts the old corners back. A suggestion is not accepted until its measurement is done, and a failed measurement leaves the row usable and marked for checking.

## 0.25.0

- **Editor: AI row suggestions**: the editor can show the rows an AI service found on the map, as dashed outlines. Choose a section or draw an area, see the estimated cost, and start. Each suggestion can be accepted, adjusted or rejected; accepting adds the row to the map in one undoable step. Nothing is saved on the map until a row is accepted. Shown only when the tool is switched on for the parish (see "Tekoälykartoitus" in the admin).
- **Editor: AI row suggestions, widths**: the widths of a suggested row run along its start and end, as detected widths of a stored row do, so a row with its first grave on the right, or a row with a few deep graves, gets the same widths as a row saved from the form.

## 0.24.0

- **AI grave mapping (server and admin)**: a parish can let an AI service read the grave rows of a map and suggest them. Off by default; a parish admin switches it on under "Tekoälykartoitus". Map images of the chosen area are sent to Anthropic, the cost is shown before a run, and each run and each month have a limit. Suggestions are only shown; nothing is saved on the map. See `docs/ai-mapping.md`.

## 0.22.0

- **Editor**: grave rows no longer split into thin slices. A row's direction comes from its stored start and end edges, which the flip, rotate and number buttons set. A row with no stored ends takes them from its shape once. Long rows, rows drawn with extra or nearly duplicate points, and rows merged by "Migrate all" are chosen from their four sides.
- **Repair**: rows saved with the wrong ends by earlier versions are corrected on load, and the editor shows the corrected rows. Nothing else is changed.
- **Grave detection and widths**: detected widths use the same unit as manual widths. Old share-based widths are converted when read. A grave divider can no longer be dragged to a negative width, and detected dividers keep at least half a grave from their neighbours.
- **Map**: the centre line of a grave row runs between the middles of its ends.

## 0.19.2

- **Preview**: a Simple map view hides grave rows and grave lines and shows each section's number inside its section. Full map stays the default. The saved preview SVG follows the selected view (#101).

## 0.1.1

- **Preview**: a Simple map view hides grave rows and grave lines and shows each section's number inside its section. Full map stays the default. The saved preview SVG follows the selected view.
- **Editor**: grave detection from the row form (#98, #99, #100) and two-finger map gestures on phones (#95, #96).

## 0.1.0

First release of Sigma. Built in phases; each phase is listed with its main result.

- **P1–P2**: project skeleton, SVG map upload with a strict sanitiser and validation.
- **P3**: sessions, roles and the admin API (tenant and graveyard grants).
- **P4–P7**: map editor (sections, lines, grave points, features), versions, publish and rollback.
- **P8**: grave import with import adapters, dry run and commit.
- **P9**: public search and locate, with the grave shown only on the map.
- **P10**: hide requests, error reports and the staff inbox; contact data cleared after retention.
- **P11**: hardening, security headers and the end-to-end suite.
- **P12**: TDM reservation notices (TDMRep, ODRL policy, notice in JSON and UI, tenant settings).
- **P12b**: deny-list wildcards (`II.*`, `II.12.*`).
- **P12c**: public MCP server for grave search (OAuth with CIMD and dynamic client registration).
- **P12d**: missing graves on import; staff keeps, hides or removes each one.
- **P12e**: Finnish, Swedish and English interface and tenant texts.
- **P13**: Docker image (`node:24-alpine`, non-root, `/healthz` health check), CI image build, and the GHCR publish workflow.

### Deployment contract

- Container: `ghcr.io/jsilvanus/simple-graveyard-mapper:0.1.0`. Migrations run on start (`docker-entrypoint.sh`); `npm run db:migrate` does the same by hand.
- Required: `DATABASE_URL` (or `DB_*`), `SESSION_SECRET`, `BASE_URL`. See `.env.example` and `docs/operations.md`.
- Data: local storage writes to `/app/data`; use `STORAGE_DRIVER=s3` for production.

### Known gaps

- Admin UI for MCP grants is a read-only view (P12c follow-up); revocation is in the API.
- Photo reordering in the editor, the asset reference cache, the keyboard-only search test and the feature popup E2E are open (P11).
- Deny-list wildcards match from the start of a code only; wildcards in the middle of a segment (for example `II.*.7`) are not supported. Open question for the parish.
- The Finnish consent terms for MCP need a review by the parish before a production launch.
