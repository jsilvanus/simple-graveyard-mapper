// Tenant TDM settings: the validation of PATCH /api/admin/t/:tenant/settings
// and the read of the current values. Empty text means "use the default", so a
// blank field is stored as NULL.
import { z } from 'zod';
import { withTenant } from '../db/withTenant.js';

/** Column names, in the order the API shows them. */
export const SETTING_FIELDS = [
  'rights_holder_name',
  'rights_holder_email',
  'tdm_policy_url',
  'grave_data_notice',
  'grave_data_request',
  'grave_data_notice_sv',
  'grave_data_notice_en',
  'grave_data_request_sv',
  'grave_data_request_en',
  'mcp_enabled',
  'public_base_url',
  'ai_mapping_enabled',
];

/** @param {unknown} value blank strings become null */
const blankToNull = (value) => (typeof value === 'string' && value.trim() === '' ? null : value);

const nameField = z.preprocess(
  blankToNull,
  z.string().trim().max(200, 'must be at most 200 characters').nullable(),
);
const emailField = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .max(254, 'must be at most 254 characters')
    .regex(/^[^@\s]+@[^@\s]+$/, 'must be an email address')
    .nullable(),
);
const urlField = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .max(2000, 'must be at most 2000 characters')
    .regex(/^https:\/\/\S+$/, 'must be an https:// address')
    .nullable(),
);
// The tenant's own public host: https, lower-case host, no port, optional path.
const publicBaseUrlField = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .max(2000, 'must be at most 2000 characters')
    .regex(
      /^https:\/\/[a-z0-9.-]+(\/[^?#\s]*)?$/,
      'must be an https:// address with a lower-case host and no port',
    )
    .transform((value) => value.replace(/\/+$/, ''))
    .nullable(),
);
const textField = z.preprocess(
  blankToNull,
  z.string().max(1000, 'must be at most 1000 characters').nullable(),
);

/** A PATCH changes any subset of the fields; null clears one. */
export const tdmSettingsPatchSchema = z
  .object({
    rights_holder_name: nameField,
    rights_holder_email: emailField,
    tdm_policy_url: urlField,
    grave_data_notice: textField,
    grave_data_request: textField,
    grave_data_notice_sv: textField,
    grave_data_notice_en: textField,
    grave_data_request_sv: textField,
    grave_data_request_en: textField,
    mcp_enabled: z.boolean(),
    public_base_url: publicBaseUrlField,
    ai_mapping_enabled: z.boolean(),
  })
  .partial()
  .refine((body) => SETTING_FIELDS.some((field) => body[field] !== undefined), {
    message: 'nothing to change',
  });

/**
 * The settings of a tenant, read in the tenant's own transaction.
 * @param {import('pg').Pool} pool
 * @param {string} tenantId
 * @returns {Promise<Record<string, string | null>>}
 */
export function readSettings(pool, tenantId) {
  return withTenant(pool, tenantId, async (client) => {
    const { rows } = await client.query(
      `SELECT ${SETTING_FIELDS.join(', ')} FROM tenants WHERE id = $1`,
      [tenantId],
    );
    return pickSettings(rows[0]);
  });
}

/**
 * @param {Record<string, unknown> | undefined} row
 * @returns {Record<string, string | null>}
 */
export function pickSettings(row) {
  return Object.fromEntries(SETTING_FIELDS.map((field) => [field, row?.[field] ?? null]));
}
