/**
 * Input rules for owner hide requests and error reports (P10). Public bodies
 * are validated here; staff decisions too. Messages are Finnish-free API
 * messages: the web UI shows its own text.
 */
import { z } from 'zod';
import { HttpError } from '../middleware/errors.js';
import { parseGraveCode } from '../../shared/svg/index.js';

/** Largest JSON body the public request endpoints accept, in bytes. */
export const REQUEST_BODY_LIMIT = 10 * 1024;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+][0-9+\- ]{4,29}$/;

/** Empty strings from forms count as "not given". */
const optional = (schema) =>
  z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());

const emailField = z.string().trim().max(254).regex(EMAIL, 'must be an email address');

const phoneField = z
  .string()
  .trim()
  .regex(PHONE, 'must be 5 to 30 characters of digits, spaces, + or -');

const gravePattern = z.string().trim().min(1).max(60);

export const hideRequestSchema = z.object({
  grave_code: gravePattern,
  reason: z.string().trim().min(1, 'is required').max(2000),
  contact_email: emailField,
  contact_phone: optional(phoneField),
  website: optional(z.string().max(200)),
});

export const errorReportSchema = z.object({
  grave_code: optional(gravePattern),
  location: z
    .object({
      x: z.number().finite().min(-1e7).max(1e7),
      y: z.number().finite().min(-1e7).max(1e7),
    })
    .nullish(),
  message: z.string().trim().min(1, 'is required').max(2000),
  contact_email: optional(emailField),
  website: optional(z.string().max(200)),
});

/** Staff decision on a hide request. Accepting needs a verified owner. */
export const hideDecisionSchema = z
  .object({
    decision: z.enum(['accept', 'decline']),
    verification: z.enum(['verified_in_person', 'verified_by_phone', 'not_verified']).nullish(),
    note: optional(z.string().trim().max(2000)),
  })
  .refine(
    (body) =>
      body.decision !== 'accept' ||
      body.verification === 'verified_in_person' ||
      body.verification === 'verified_by_phone',
    {
      message: 'accept needs verification as verified_in_person or verified_by_phone',
      path: ['verification'],
    },
  );

export const errorDecisionSchema = z.object({
  status: z.literal('closed'),
  note: optional(z.string().trim().max(2000)),
});

/**
 * @template T
 * @param {z.ZodType<T>} schema
 * @param {unknown} body
 * @returns {T}
 */
export function parseRequestBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'} ${issue.message}`)
      .join('; ');
    throw new HttpError(400, message);
  }
  return result.data;
}

/**
 * The grave code must be a real code shape (it need not exist on the map).
 *
 * @param {string} code
 * @returns {string} the code as given, trimmed
 */
export function requireGraveCodeShape(code) {
  const parsed = parseGraveCode(code);
  if (!parsed.ok) throw new HttpError(400, `grave_code: ${parsed.message}`);
  return code;
}

/**
 * Honeypot: a non-empty `website` field marks the submission as a bot.
 *
 * @param {unknown} body
 * @returns {boolean}
 */
export function isHoneypotFilled(body) {
  return typeof body?.website === 'string' && body.website.trim() !== '';
}

/**
 * @param {unknown} body
 * @returns {boolean} true when the body is larger than REQUEST_BODY_LIMIT once parsed
 */
export function isOversized(body) {
  return Buffer.byteLength(JSON.stringify(body ?? {}), 'utf8') > REQUEST_BODY_LIMIT;
}
