# AI grave mapping

AI grave mapping reads the grave rows of a map and suggests them to the person
who maps. It is off for every parish until a parish admin switches it on and the
server has a key. Nothing it suggests is saved on the map: a suggestion is only
shown, and the mapper decides what to keep.

## What leaves the server

- Map images of the chosen area are sent to Anthropic (Claude), one crop at a
  time. A crop is a greyscale PNG of up to `AI_CROP_PX` pixels a side, with
  `AI_CROP_OVERLAP_PX` overlap to the next crop. Blank crops are not sent.
- The request holds the image, a fixed prompt (`PROMPT_VERSION` in
  `src/server/ai/prompt.js`) and the JSON schema of the answer.
- No grave records, names, user data or other parish data is sent.
- The provider may keep the images for up to 30 days. A scanned map may have
  names written on it, so the admin page asks the mapper to check the map first.

## Settings and gates

| Gate                               | Refusal                            |
| ---------------------------------- | ---------------------------------- |
| Tenant switch `ai_mapping_enabled` | `403`, off by default              |
| Right `map` on the graveyard       | `403`                              |
| Server key `ANTHROPIC_API_KEY`     | `503`, "not set up on this server" |

The switch is a parish setting (admin page "Tekoälykartoitus", or `PATCH
/t/:tenant/settings`). It is not part of the public TDM notice.

## Costs and limits

Prices are in `src/server/ai/prices.js` (USD per million tokens, checked on the
date written there, with the source URL). `AI_PRICE_INPUT_USD` and
`AI_PRICE_OUTPUT_USD` override them for a model that is not in the table.

- Estimate per crop: image tokens (`ceil(w/28) * ceil(h/28)`) plus 2000 prompt
  tokens as input, and 6000 output tokens expected. The highest cost assumes
  16000 output tokens. The 6000 is an assumption to be calibrated against real
  runs.
- A run is refused (`422`) when its expected cost is over `AI_MAX_RUN_USD`, when
  it would pass `AI_MONTHLY_USD` for the UTC month, or when it has more than 60
  crops (`reason`: `run_limit`, `month_limit`, `too_many_crops`).
- The create checks the estimate the user saw (`confirmed_usd`). If the estimate
  is now more than one cent higher, the create is refused with `409`.
- During a run, before each crop the spent cost plus the highest cost of the
  crops in flight plus this crop's highest cost must stay within
  `AI_MAX_RUN_USD`. Otherwise the run stops with `stopped` / `run_limit` and keeps
  what it has. Because the check uses the highest cost, a run whose estimate is
  close to the run limit can stop before its last crops.
- Only one run per graveyard can be running (`409` otherwise). The monthly limit
  counts finished runs at their cost and running ones at the larger of their cost
  and their reserve.

## Runs

A run is started by `POST` and worked in the server process after the response.
Two crops are sent at a time. Each row is four corners (`corners`: `[x, y]` pairs
in pixels of its crop, around the row in either order), so a leaning row is
described by its own lines, not an upright box. A row is kept when its corners
lie inside the crop (a corner up to 5 px outside is clamped; further out the row
is dropped), it is a convex quadrilateral (a self-crossing input is sorted first),
and its thickness, the thinner of its mean short side and the distance between its
long sides, is at least 8 px. A dropped row is reported with a reason (`outside_image`,
`not_a_quad`, `not_convex`, `too_thin`, `count_invalid`, `too_many`).

Each crop's rows are merged with the rows of the neighbouring crops
(`src/server/ai/merge.js`). Two sightings are one row when their tilts differ by
at most 10 degrees, the convex overlap of the two quadrilaterals is at least 60 %
of the smaller (10 % when both are cut off by their crops), and the centre of one
lies on the line through the centre of the other along their mean tilt, within
half the thinner of the two rows. Two parallel rows that share a long side are
never one row. Two cut-off pieces of one row are joined into one row that keeps
each outer piece's far end, so it follows the lean of both; three pieces join too.
The join's count is unknown (`graves` is null).

- `auth` or `rejected` from the provider stops the run as `failed`.
- A map image whose file is not in storage (a tile the crop meets has no stored file)
  stops the run as `failed` with `background_missing`. No request is sent for that crop
  and no cost is booked; rows from the crops before are kept. The editor shows a message
  that the map image file is missing.
- Other errors and model refusals or truncations skip that crop. If every crop is
  skipped, the run is `failed` with the last code.
- A run that is not updated for 10 minutes (the process stopped) is set to
  `failed` with `interrupted`, and its cost is taken as its reserve.
- Cancel (`POST .../runs/:id/cancel`) keeps the suggestions found so far. No new
  crop is sent. Requests already sent are not aborted: they finish, and their
  tokens and cost are added to the run, while its suggestions and count do not
  change.

## Outline of a suggested row

The editor draws each suggestion from the four corners the server or agent sent.
This outline is the default and is what the mapper gets for every suggestion, from
the server or from an agent. The corner finder's corners are used only when the
finder is confident and each corner is within `max(6, min(15, 0.2 × row thickness))`
background pixels of the rough corner in the same place. Otherwise the rough outline
is kept. `Adjust corners` works as before. (`chooseOutline` in
`src/web/admin/core/aiSuggestions.js`, which says whether the outline is `ai` or `finder`.)

No corner is certain, so every suggestion card has a neutral line: "Tarkista kulmat
kartalta." (check the corners on the map). When the corners came from the finder and
have not been dragged by the person, the line says they were fitted to the lines in the
image. A row without remarks shows no mark and no "ready" badge. The button that accepts
the rows without remarks is shown only when there are some, and it says the person has
checked the corners: "Olen tarkistanut kulmat: hyväksy rivit, joissa ei ole huomautuksia".
The magic wand's corners are always proposed with the banner "Kulmat ovat ehdotus.
Tarkista ne ennen tallennusta." Even a `confident` answer of the finder can be wrong, for
example when only a part of a row is meant; `docs/corner-finder.md` has the method and the
measured numbers.

- Suggestions are emptied after 90 days by the daily retention job. The run and
  its cost stay, so the monthly limit still counts them.

## With Claude Code or another agent

A run can also be given to an agent: Claude Code, or another agent with a shell
that can view images. It needs no key on the server, no sign-in and no installed
connector. The admin gets one text and gives it to the agent.

1. The mapper chooses a section or draws an area and presses "Give to Claude
   Code" (`POST .../ai-mapping/agent-runs`). The server plans the crops as for a
   server run (at most 200 crops) and returns the text once.
2. The agent works through the run with four calls under `/api/agent/t/:tenant/g/:graveyard/runs/:id`:
   the run's status, one crop image (PNG), the known rows that meet the crop, and
   its answer (`PUT .../crops/:n`). The answer is checked as for a server run.
   A blank crop is answered by the server with `204` and no rows.
   When a map image of the crop is missing from storage the server answers `409` with
   `details.code` `background_missing`. The crop is not recorded and the run stays open:
   the agent stops and tells the person, who can cancel the run.
3. When every crop has an answer the run is `done` and the suggestions are shown for
   review. The agent never changes the map. The key stays valid until it expires, so a
   lost reply to the last answer can be checked: `GET` the run says `finished: true`,
   and every other call gets `409`.

### In the editor

- The tool button shows when the parish has the switch on. "Estimate" and the server run show only when the server has a key. "Give to Claude Code" is the primary action when it does not.
- After "Give to Claude Code" the panel shows the text read-only, with "Copy" (the clipboard, or the field selected when the clipboard is refused), three short steps, the progress "{done} / {total} images read" and the time the text is valid until. The text is kept in memory only: after a reload the panel shows the progress and "New text" (a new key; the old text stops working at once). "Cancel" ends the run and keeps what was found.
- An agent run is polled every 5 seconds, every 15 seconds after 10 minutes, and not while the tab is hidden. When it ends, the suggestions open as for a server run.
- Known rows are the rows of the map inside the area, in background pixels, with their section and printed label only. A label that does not look like a row number, and a section label over 20 characters, is not sent.
- "Earlier suggestions" lists this graveyard's ended runs of the last 30 days that have suggestions. Opening one uses the whole map and needs the same background.

### What leaves the server, and to whom

- The agent's own provider receives the crop images and the text, through the
  agent's own account: the agent app of the person who pastes the text (for
  example Claude Code). Sigma sends nothing to a model for an agent run. Its
  provider and retention terms apply to that account, not to Sigma.
- The text carries the run's address and key. The known rows are sent to the
  agent in the crop's pixels, with section and label only, never names.
- The printed names on the map are part of the images and go to the agent with
  them. The admin page asks the mapper to check the map first.

### The key

- One key per run, of the form `sgm_` and 32 random bytes. Only its SHA-256 is
  stored. It is shown once in the text, is never in a URL, a log, the audit or an
  error, and is compared in constant time.
- It is valid for 24 hours. A new key and text for a running run (`POST
.../runs/:id/agent-key`) replace the old key at once; use this for a lost text.
- Cancel ends the run and its key, and keeps the suggestions found. When the key
  expires the run is `stopped` with `agent_expired` if some crop was answered, and
  `failed` with the same code when none was. Its suggestions are kept.
- Every agent request is refused with the same `401` (wrong or old key, another
  run, graveyard or tenant, a cancelled run, switch off, or expiry). The agent
  routes read no cookie, allow no cross-origin use, send `Cache-Control: no-store`
  and allow 120 requests a minute per address. They are mounted before the site
  password gate: the key the run was made with is the check, and a gated site still
  answers a valid key.
- Agent runs are counted in the audit as `ai.mapping.start` (with
  `executor: 'agent'`) and `ai.mapping.finish`; a new key is `ai.mapping.agent_key`.
  The audit is written under the person who created the run.

### Gates

| Gate                                       | Refusal                              |
| ------------------------------------------ | ------------------------------------ |
| Tenant switch `ai_mapping_enabled`         | `403` to create, `401` for the agent |
| Right `map` on the graveyard (create, key) | `403`                                |
| Server key `ANTHROPIC_API_KEY`             | not needed                           |

The agent's text is made by `src/server/ai/agentInstructions.js`; its rules are the
same as the API prompt's (`SHARED_RULES` in `src/server/ai/prompt.js`).

### Duplicates

Nothing is dropped for overlap. In the suggestions list, a suggestion that covers more than half
of another one is marked as likely the same row ("Probably the same row as ..."). A partial overlap
of 15 to 50 % with a similar tilt (within 10 degrees) is marked as possible. The summary counts the
detections and the probable unique rows (groups of likely duplicates). Marked suggestions are
never accepted by "accept clear". In the zoomed review, a row that another crop also sees is marked
the same way, in background pixels. The reviewer keeps one or both.

### Zoomed review

"Tarkastele suurennettuna" (Zoomed review) in the suggestions panel opens the run crop by
crop, apart from the map. The list `GET .../ai-mapping/runs/:id/crops` gives each crop's place in
the background, its state (`rows`, `none` or `open`: not read yet, or failed) and its rows in
the crop's own pixels. `GET .../runs/:id/crops/:n/image` gives the crop as the model saw it
(PNG, or `204` for a blank crop). Server runs do not store their crop plan: it is planned again
from the run's area and crop settings, as the runner planned it. Nothing here changes the map.

## Over MCP

A signed-in mapper can run the same job from an AI app connected to Sigma's MCP
server, without a key or a shell (`docs/mcp.md`, "Mapping"). It makes an agent
run on one section: the server takes the first background of the saved working
copy, the section's box and the known rows, as the editor does. The box is cut into
crops of at most 640 px that share 220 px (no known model shrinks that, so
coordinates stay exact), at most 150. What is more than 60 px outside the section's
outline is white, and crops that show nothing of it are left out. A shrunk overview
with the crop numbers comes with the run; the AI then reads one crop at a time and
answers in that crop's pixels, which the server moves to their place on the
background. Parts of one row from several crops are joined, and the joined count
comes from the printed grave numbers when they fit the length. Each image is sent in
the tool result as PNG, or as WebP when the PNG is over 90 000 bytes. The images and
known rows go to the provider of the AI app.
The audit of the start has `via: 'mcp'`, and `agent: true` for an agent account.

## Audit

`ai.mapping.start` is written when a run is created (crops, estimated cost,
model) and `ai.mapping.finish` when it ends (status, crops done, cost). The
action names use dots only because the audit table's check constraint does not
allow an underscore in the first segment.

## Files

- Config values: `src/server/config.js` (`config.ai`)
- `src/server/ai/overview.js`, `mcpRun.js`, `crops.js`, `prompt.js`, `claude.js`, `merge.js`, `runs.js`
- `src/server/routes/aiMapping.js` (API), `src/web/admin/pages/aiMapping.js` (admin switch)
- `migrations/023_ai_mapping.sql` (tenant switch and `ai_mapping_runs`, row-level security forced)
- `migrations/024_ai_agent_runs.sql` (agent columns on `ai_mapping_runs`)
- `src/server/ai/agent.js`, `agentRuns.js`, `agentInstructions.js`, `src/server/routes/agent.js` (agent)
