# Import adapters

An import adapter turns one source file, exported from an external grave
register, into normalised grave rows. Sigma runs every import the same way: a dry
run that classifies each row, a staff review, then a commit or a discard. The
adapter only parses and normalises. It never writes to the database and never
sees another graveyard's data.

Adapters live in `src/server/import/adapters/`. The registry is
`src/server/import/adapters/index.js`. The rules that the admin pre-filter and
the server share live in `src/shared/import/`, so both sides agree.

## The interface

An adapter is a module with these named exports, or a default export with the
same keys:

| Export                         | Signature                                                       | Purpose                                                                                                            |
| ------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`                         | `string`                                                        | Unique key. Stored in `import_adapter_config.adapter` and used in the URL (`/imports`, `/import-config/:adapter`). |
| `defaults()`                   | `() => config`                                                  | Config used when a graveyard has none stored.                                                                      |
| `configSchema`                 | zod schema                                                      | Validates a stored config on every write and read. Use `.strict()` so typos fail.                                  |
| `parse(buffer, config)`        | `Buffer → RawRow[]`                                             | Splits the file into raw rows. Each raw row has `rowNumber` and `cells`. The header is excluded.                   |
| `isRemovedRow(rawRow, config)` | `→ boolean`                                                     | `true` for rows the source marks as removed. They are skipped, never inserted.                                     |
| `normalise(rawRow, config)`    | `→ { section, line, place, slot, code, name, birth, death, … }` | Returns the canonical grave fields. Grave codes use the form in `svg-schema.md`.                                   |

`normalise` returns `null` (or throws a row error) when a row cannot be used. The
importer records it as an `invalid` outcome with its row number and reason.
Names and codes are not written to the audit log; counts are.

## Config

A config is plain JSON stored per graveyard in `import_adapter_config`, and
edited by a tenant admin. For the Hauta-Prime adapter it looks like this:

```json
{
  "columns": {
    "name": 2,
    "grave_code": 1,
    "legacy_grave": 3,
    "removal": 9,
    "birth_date": 5,
    "death_date": 6
  },
  "slot": {
    "pattern": "^(.*)([ab])$",
    "map": { "a": "a", "b": "b" }
  },
  "hasHeader": true
}
```

- Column numbers are 1-based.
- `slot.pattern` is a regular expression with at least two capture groups: the
  base code and the slot letter. `slot.map` turns the captured letter into `a` or
  `b`. Keys are single letters. Each source system writes its slot differently,
  so this mapping is the only place that knows about it.
- Dates: the source may give a full date or only a year. Both are kept
  (`birth_date` or `birth_year`).

Column numbers and the slot pattern are not yet confirmed against a real
register export, so each graveyard must be configured against a sample before its
first import.

## Hauta-Prime

The first adapter (`hauta-prime.js`) reads the CSV grave-register export. Its
parsing and normalisation are in `src/shared/import/hauta-prime.js`, and the
fixture for tests is `test/fixtures/import/hauta-prime-sample.csv`.

## Adding an adapter

1. **Write the parser.** Create `src/server/import/adapters/<name>.js` with the
   exports above. If the rules are needed in the browser too, put them in
   `src/shared/import/<name>.js` and import them from the adapter.
2. **Write a config schema** with `.strict()`, and a `defaults()` that is valid
   against it.
3. **Register it** in `src/server/import/adapters/index.js`:

   ```js
   import myAdapter from './my-adapter.js';
   export const adapters = new Map([
     [hautaPrime.name, hautaPrime],
     [myAdapter.name, myAdapter],
   ]);
   ```

4. **Add a fixture** under `test/fixtures/import/` with a few good rows, a removed
   row, a row with a slot, a year-only date and an invalid row.
5. **Test it.** Unit tests cover `parse`, `isRemovedRow` and `normalise` on the
   fixture. The integration test `test/integration/graves-import.test.js` should
   get a case that runs a dry run and a commit with exact counts.
6. **Document the config** in this file, next to Hauta-Prime, with an example.

The importer, the classification rules (`to_insert`, `existing`, `denied`,
`duplicate`, `invalid`) and the commit logic are shared. An adapter does not
change them.

## What an adapter must not do

- Write to the database, call the network or read files other than the buffer it
  is given.
- Keep state between files.
- Put names or codes in logs, errors that reach the client, or audit payloads.
