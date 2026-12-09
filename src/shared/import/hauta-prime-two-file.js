/**
 * Pure frontend two-file Hauta-Prime pre-processor.
 *
 * Takes two Hauta-Prime exports:
 *   1. Graves ("haudat"): Tunniste, Nykyiset vainajat, Historiavainajat
 *   2. Deceased ("vainajat"): Nimi, Henkilötunnus (optional), Kuolinaika (optional), Hauta
 *
 * - Builds the list of historical deceased from the graves file and strips matching
 *   rows from the deceased import list.
 * - Converts Finnish henkilötunnus (HETU) values to ISO birth dates (YYYY-MM-DD)
 *   and drops the HETU so it never leaves the browser.
 * - Handles missing birth/death dates gracefully.
 * - Normalises Hauta-Prime grave codes (e.g. `R,  1,   01,    2, 2` -> `1.1.2`).
 */
import { formatGraveCode, parseGraveCode } from '../svg/graveCode.js';
import { parseCsv, writeCsv } from './csv.js';
import { parseDateCell } from './dates.js';
import { cellAt, defaultConfig, layoutWidth } from './hauta-prime.js';
import { hetuToBirthDate } from './hetu.js';

const SURNAME_PARTICLES = new Set([
  'af',
  'von',
  'van',
  'de',
  'del',
  'della',
  'di',
  'du',
  'la',
  'le',
  'zu',
  'zur',
  'ten',
  'ter',
  'op',
  'den',
  'der',
]);

/**
 * Default two-file layout matching Hauta-Prime exports.
 * Line numbers and column numbers are 1-based.
 */
export function defaultTwoFileOptions() {
  return {
    gravesStartLine: 8,
    deceasedStartLine: 7,
    gravesColumns: {
      grave: 1,
      current: 2,
      historical: 3,
    },
    deceasedColumns: {
      name: 1,
      hetu: 2,
      deathDate: 3,
      grave: 4,
    },
  };
}

/**
 * Parses a Hauta-Prime grave code such as `R,  1,   01,    2, 2` or
 * `R,  1,   01,    6, 6, 7, 8`, or an already-canonical `1.1.2[.a]`.
 *
 * @param {string} raw
 * @returns {{ ok: true, code: string, graveyardCode: string | null, matchKey: string } | { ok: false, error: string }}
 */
export function parseHautaPrimeCode(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: false, error: 'code_missing' };

  const direct = parseGraveCode(trimmed);
  if (direct.ok) {
    const code = formatGraveCode(direct.value).value;
    return { ok: true, code, graveyardCode: null, matchKey: code };
  }

  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length < 4) return { ok: false, error: 'format' };

  const graveyardCode = parts[0];
  const section = /^\d+$/.test(parts[1]) ? String(Number(parts[1])) : parts[1];
  const line = /^\d+$/.test(parts[2]) ? String(Number(parts[2])) : parts[2];

  const placeMatch = /^0*([1-9]\d*)(?:\.?([aAbB]))?$/.exec(parts[3]);
  if (!placeMatch) return { ok: false, error: 'place' };
  const place = placeMatch[1];
  const slot = placeMatch[2] ? placeMatch[2].toLowerCase() : null;

  const candidate = `${section}.${line}.${place}${slot ? `.${slot}` : ''}`;
  const parsed = parseGraveCode(candidate);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const code = formatGraveCode(parsed.value).value;
  return {
    ok: true,
    code,
    graveyardCode,
    matchKey: graveyardCode ? `${graveyardCode.toUpperCase()}:${code}` : code,
  };
}

/**
 * Parses a space-separated Hauta-Prime name list cell such as:
 *   `Surname, 1st 2nd Surname, 1st 2nd SURNAME, FIRST SECOND, SURNAME, FIRST SECOND`
 * Handles multi-word surnames with particles (`von`, `af`, `van`, `de`, `la`, etc.).
 *
 * @param {string} cell
 * @returns {string[]}
 */
export function parseHautaPrimeNameList(cell) {
  const trimmed = String(cell ?? '').trim();
  if (!trimmed) return [];

  const tokens = trimmed.split(/\s+/);
  /** @type {{ surnameTokens: string[], givenTokens: string[] }[]} */
  const people = [];
  /** @type {string[]} */
  let pendingPrefix = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const hasComma = token.endsWith(',');
    const nextHasComma = i + 1 < tokens.length && tokens[i + 1].endsWith(',');

    if (hasComma && !nextHasComma) {
      const surnameCore = token.slice(0, -1).trim();
      if (!surnameCore) continue;

      const surnameTokens = [...pendingPrefix];
      pendingPrefix = [];

      if (people.length > 0 && surnameTokens.length === 0) {
        const prev = people[people.length - 1];
        while (
          prev.givenTokens.length > 1 &&
          SURNAME_PARTICLES.has(prev.givenTokens[prev.givenTokens.length - 1].toLowerCase())
        ) {
          surnameTokens.unshift(prev.givenTokens.pop());
        }
      }
      surnameTokens.push(surnameCore);
      people.push({ surnameTokens, givenTokens: [] });
    } else {
      const clean = hasComma ? token.slice(0, -1).trim() : token;
      if (!clean) continue;
      if (people.length === 0) {
        pendingPrefix.push(clean);
      } else {
        people[people.length - 1].givenTokens.push(clean);
      }
    }
  }

  if (people.length === 0 && pendingPrefix.length > 0) {
    return [pendingPrefix.join(' ')];
  }

  return people
    .map(({ surnameTokens, givenTokens }) => {
      const surname = surnameTokens.join(' ');
      return givenTokens.length > 0 ? `${surname}, ${givenTokens.join(' ')}` : surname;
    })
    .filter((name) => name.length > 0);
}

/**
 * Normalises a person name for case-insensitive matching between exports.
 *
 * @param {string} name
 * @returns {string}
 */
export function normalizePersonName(name) {
  return String(name ?? '')
    .toLowerCase()
    .replaceAll(',', ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pre-processes the two Hauta-Prime exports in the browser.
 *
 * @param {{
 *   gravesText: string,
 *   deceasedText: string,
 *   options?: ReturnType<typeof defaultTwoFileOptions>,
 *   config?: import('./hauta-prime.js').HautaPrimeConfig,
 * }} input
 */
export function prefilterTwoFiles({ gravesText, deceasedText, options, config }) {
  const opts = {
    ...defaultTwoFileOptions(),
    ...options,
    gravesColumns: { ...defaultTwoFileOptions().gravesColumns, ...options?.gravesColumns },
    deceasedColumns: { ...defaultTwoFileOptions().deceasedColumns, ...options?.deceasedColumns },
  };
  const targetConfig = config ?? defaultConfig();

  const gravesParsed = parseCsv(gravesText, { keepEmptyRows: true });
  const gravesDataStart = Math.max(1, opts.gravesStartLine) - 1;
  /** @type {Set<string>} */
  const historicalSet = new Set();
  /** @type {{ rowNumber: number, grave_code: string, name: string }[]} */
  const historicalList = [];

  for (let idx = gravesDataStart; idx < gravesParsed.rows.length; idx += 1) {
    const cells = gravesParsed.rows[idx];
    if (!cells.some((c) => c.trim() !== '')) continue;

    const rawGrave = cellAt(cells, opts.gravesColumns.grave);
    const graveInfo = parseHautaPrimeCode(rawGrave);
    const graveKey = graveInfo.ok ? graveInfo.matchKey : rawGrave.trim();
    const displayCode = graveInfo.ok ? graveInfo.code : rawGrave.trim();

    const historicalCell = cellAt(cells, opts.gravesColumns.historical);
    const names = parseHautaPrimeNameList(historicalCell);
    for (const name of names) {
      const norm = normalizePersonName(name);
      if (!norm) continue;
      historicalSet.add(`${graveKey}\u0000${norm}`);
      historicalList.push({ rowNumber: idx + 1, grave_code: displayCode, name });
    }
  }

  const deceasedParsed = parseCsv(deceasedText, { keepEmptyRows: true });
  const deceasedDataStart = Math.max(1, opts.deceasedStartLine) - 1;

  /** @type {{ rowNumber: number, name: string, grave_code: string, birth_date: string, death_date: string }[]} */
  const keptRows = [];
  /** @type {{ rowNumber: number, name: string, grave_code: string }[]} */
  const strippedRows = [];

  let totalDeceased = 0;
  let hetuConvertedCount = 0;
  let hetuInvalidCount = 0;
  let missingBirthCount = 0;
  let missingDeathCount = 0;

  for (let idx = deceasedDataStart; idx < deceasedParsed.rows.length; idx += 1) {
    const cells = deceasedParsed.rows[idx];
    if (!cells.some((c) => c.trim() !== '')) continue;
    totalDeceased += 1;

    const name = cellAt(cells, opts.deceasedColumns.name).trim();
    const rawGrave = cellAt(cells, opts.deceasedColumns.grave);
    const graveInfo = parseHautaPrimeCode(rawGrave);
    const graveKey = graveInfo.ok ? graveInfo.matchKey : rawGrave.trim();
    const graveCode = graveInfo.ok ? graveInfo.code : rawGrave.trim();

    const normName = normalizePersonName(name);
    if (normName && historicalSet.has(`${graveKey}\u0000${normName}`)) {
      strippedRows.push({ rowNumber: idx + 1, name, grave_code: graveCode });
      continue;
    }

    const rawHetu = cellAt(cells, opts.deceasedColumns.hetu);
    const hetuResult = hetuToBirthDate(rawHetu);
    let birthDate = '';
    if (hetuResult.ok && hetuResult.kind === 'date') {
      birthDate = hetuResult.value;
      hetuConvertedCount += 1;
    } else if (!hetuResult.ok) {
      hetuInvalidCount += 1;
      missingBirthCount += 1;
    } else {
      missingBirthCount += 1;
    }

    const rawDeath = cellAt(cells, opts.deceasedColumns.deathDate).trim();
    let deathDate = '';
    if (rawDeath === '') {
      missingDeathCount += 1;
    } else {
      const parsedDeath = parseDateCell(rawDeath);
      if (parsedDeath.ok && parsedDeath.kind === 'date') deathDate = parsedDeath.value;
      else if (parsedDeath.ok && parsedDeath.kind === 'year') deathDate = String(parsedDeath.value);
      else deathDate = rawDeath;
    }

    keptRows.push({
      rowNumber: idx + 1,
      name,
      grave_code: graveCode,
      birth_date: birthDate,
      death_date: deathDate,
    });
  }

  const birthCol = targetConfig.columns.birth_date ?? 5;
  const deathCol = targetConfig.columns.death_date ?? 6;
  const width = Math.max(layoutWidth(targetConfig), birthCol, deathCol);
  const blankRow = () => Array.from({ length: width }, () => '');
  const csvRows = [];
  if (targetConfig.hasHeader) {
    const header = blankRow();
    header[targetConfig.columns.name - 1] = 'Nimi';
    header[targetConfig.columns.grave_code - 1] = 'Hauta';
    header[birthCol - 1] = 'Syntymaaika';
    header[deathCol - 1] = 'Kuolinaika';
    csvRows.push(header);
  }
  for (const item of keptRows) {
    const row = blankRow();
    row[targetConfig.columns.name - 1] = item.name;
    row[targetConfig.columns.grave_code - 1] = item.grave_code;
    row[birthCol - 1] = item.birth_date;
    row[deathCol - 1] = item.death_date;
    csvRows.push(row);
  }

  return {
    totalDeceased,
    keptCount: keptRows.length,
    removedCount: strippedRows.length,
    historicalList,
    strippedRows,
    keptRows,
    hetuConvertedCount,
    hetuInvalidCount,
    missingBirthCount,
    missingDeathCount,
    csv: writeCsv(csvRows),
  };
}
