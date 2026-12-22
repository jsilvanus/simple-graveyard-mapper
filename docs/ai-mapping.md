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
Two crops are sent at a time. Each crop's rows are merged with the rows of the
neighbouring crops (`src/server/ai/merge.js`). Two sightings are one row when
their angles differ by at most 10 degrees, they share at least 60 % of the
smaller box (10 % when both are cut off by their crops), and the centre of one
lies on the line through the centre of the other along their mean angle, within
half the thinner of the two rows. The thickness of a row comes from its box and
tilt. Two cut-off pieces of one row are joined into one row, whose count is
unknown (`graves` is null).

- `auth` or `rejected` from the provider stops the run as `failed`.
- Other errors and model refusals or truncations skip that crop. If every crop is
  skipped, the run is `failed` with the last code.
- A run that is not updated for 10 minutes (the process stopped) is set to
  `failed` with `interrupted`, and its cost is taken as its reserve.
- Cancel (`POST .../runs/:id/cancel`) keeps the suggestions found so far. No new
  crop is sent. Requests already sent are not aborted: they finish, and their
  tokens and cost are added to the run, while its suggestions and count do not
  change.
- Suggestions are emptied after 90 days by the daily retention job. The run and
  its cost stay, so the monthly limit still counts them.

## Audit

`ai.mapping.start` is written when a run is created (crops, estimated cost,
model) and `ai.mapping.finish` when it ends (status, crops done, cost). The
action names use dots only because the audit table's check constraint does not
allow an underscore in the first segment.

## Files

- Config values: `src/server/config.js` (`config.ai`)
- `src/server/ai/crops.js`, `prompt.js`, `claude.js`, `merge.js`, `runs.js`
- `src/server/routes/aiMapping.js` (API), `src/web/admin/pages/aiMapping.js` (admin switch)
- `migrations/023_ai_mapping.sql` (tenant switch and `ai_mapping_runs`, row-level security forced)
