import { randomUUID } from 'node:crypto';
import { scrubPayload } from './scrub.js';

export const ACTION_PATTERN = /^[a-z]+(\.[a-z_]+)+$/;

/** @param {unknown} value @returns {string | null} */
function toJsonOrNull(value) {
  return value === null ? null : JSON.stringify(value);
}

export class AuditError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditError';
  }
}

/**
 * Appends one audit event. Call it inside the same transaction as the change it
 * records, after the tenant context is set, so the event commits or rolls back
 * with the change.
 *
 * @param {import('pg').PoolClient} client transaction with app.tenant_id set to tenantId
 * @param {{
 *   tenantId: string,
 *   graveyardId?: string | null,
 *   actorSub: string,
 *   action: string,
 *   target: string,
 *   before?: unknown,
 *   after?: unknown,
 *   correlationId?: string,
 * }} event
 * @returns {Promise<string>} the correlation id used
 */
export async function record(client, event) {
  const { tenantId, graveyardId = null, actorSub, action, target } = event;
  if (typeof action !== 'string' || !ACTION_PATTERN.test(action)) {
    throw new AuditError(`invalid audit action: ${action}`);
  }
  if (typeof target !== 'string' || target.length === 0 || target.length > 500) {
    throw new AuditError('audit target must be 1-500 characters');
  }
  if (typeof actorSub !== 'string' || actorSub.length === 0) {
    throw new AuditError('audit actor is required');
  }
  const correlationId = event.correlationId ?? randomUUID();
  await client.query(
    `INSERT INTO audit_events
       (tenant_id, graveyard_id, actor_sub, action, target, before, after, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      tenantId,
      graveyardId,
      actorSub,
      action,
      target,
      toJsonOrNull(scrubPayload(event.before)),
      toJsonOrNull(scrubPayload(event.after)),
      correlationId,
    ],
  );
  return correlationId;
}
