/**
 * Audit payload scrubbing (docs/implementation-plan.md, section 4: owner contact
 * data never reaches audit_events). Keys are matched case-insensitively at any
 * depth. Payloads over the size limit are replaced by a short marker.
 */

export const SCRUBBED_KEYS = Object.freeze(['contact_email', 'contact_phone', 'email', 'phone']);
export const MAX_PAYLOAD_BYTES = 8192;

const SCRUBBED = new Set(SCRUBBED_KEYS);

/**
 * @param {unknown} value
 * @returns {unknown} a copy without the scrubbed keys
 */
export function scrubValue(value) {
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      if (SCRUBBED.has(key.toLowerCase())) continue;
      out[key] = scrubValue(inner);
    }
    return out;
  }
  return value;
}

/**
 * Scrubs and size-limits an audit payload.
 *
 * @param {unknown} payload
 * @param {{ maxBytes?: number }} [options]
 * @returns {unknown} JSON-safe value, or null when there is no payload
 */
export function scrubPayload(payload, { maxBytes = MAX_PAYLOAD_BYTES } = {}) {
  if (payload === undefined || payload === null) return null;
  const clean = scrubValue(payload);
  const json = JSON.stringify(clean);
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > maxBytes) return { truncated: true, bytes };
  return clean;
}
