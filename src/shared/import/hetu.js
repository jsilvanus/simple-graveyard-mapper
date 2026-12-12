/**
 * Pure Finnish henkilötunnus (HETU) to birth date converter.
 * Runs in the browser pre-filter so personal identity codes are stripped
 * before anything is sent to the server.
 */

const CENTURY_BASE = {
  '+': 1800,
  '-': 1900,
  Y: 1900,
  X: 1900,
  W: 1900,
  V: 1900,
  U: 1900,
  A: 2000,
  B: 2000,
  C: 2000,
  D: 2000,
  E: 2000,
  F: 2000,
};

const HETU_RE = /^(\d{2})(\d{2})(\d{2})([+\-YXWVUABCDEF])(\d{3})([0-9A-Za-z])$/;

/**
 * Extracts an ISO birth date (`YYYY-MM-DD`) from a Finnish henkilötunnus.
 * Blank input returns `{ ok: true, kind: 'none' }` so records without a HETU
 * are accepted without a birth date.
 *
 * @param {string} raw
 * @returns {{ ok: true, kind: 'none' } | { ok: true, kind: 'date', value: string } | { ok: false, error: 'hetu_format' | 'hetu_date' }}
 */
export function hetuToBirthDate(raw) {
  const value = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (value === '') return { ok: true, kind: 'none' };

  const match = HETU_RE.exec(value);
  if (!match) return { ok: false, error: 'hetu_format' };

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = CENTURY_BASE[match[4]] + Number(match[3]);

  if (month < 1 || month > 12 || day < 1) return { ok: false, error: 'hetu_date' };
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, error: 'hetu_date' };
  }

  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { ok: true, kind: 'date', value: iso };
}
