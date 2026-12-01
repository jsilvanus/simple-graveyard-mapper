/**
 * Date cells in source files. Accepted: `d.m.yyyy` (1 or 2 digit day and
 * month), `yyyy-mm-dd`, and a bare `yyyy`. A bare year is kept as a year, never
 * completed to a date. Blank means no value.
 *
 * @param {string} raw
 * @returns {{ ok: true, kind: 'none' } | { ok: true, kind: 'date', value: string } | { ok: true, kind: 'year', value: number } | { ok: false, error: string }}
 */
export function parseDateCell(raw) {
  const value = raw.trim();
  if (value === '') return { ok: true, kind: 'none' };

  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (m) return dateResult(Number(m[3]), Number(m[2]), Number(m[1]));

  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return dateResult(Number(m[1]), Number(m[2]), Number(m[3]));

  m = /^(\d{4})$/.exec(value);
  if (m) {
    const year = Number(m[1]);
    if (year >= 1 && year <= 9999) return { ok: true, kind: 'year', value: year };
    return { ok: false, error: 'date_format' };
  }
  return { ok: false, error: 'date_format' };
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 */
function dateResult(year, month, day) {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return { ok: false, error: 'date_value' };
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { ok: false, error: 'date_value' };
  }
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { ok: true, kind: 'date', value: iso };
}
