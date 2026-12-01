import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  errorReportSchema,
  hideDecisionSchema,
  hideRequestSchema,
  isHoneypotFilled,
  isOversized,
  parseRequestBody,
  REQUEST_BODY_LIMIT,
  requireGraveCodeShape,
} from '../../../src/server/requests/validation.js';

const hide = {
  grave_code: 'II.12.7',
  reason: 'Haudan omistaja pyytää piilottamista.',
  contact_email: 'omistaja@example.org',
};

describe('hide request body', () => {
  it('accepts the required fields and an optional phone', () => {
    const body = parseRequestBody(hideRequestSchema, {
      ...hide,
      contact_phone: '+358 40 123 4567',
    });
    assert.equal(body.contact_phone, '+358 40 123 4567');
  });

  it('treats an empty phone as not given', () => {
    const body = parseRequestBody(hideRequestSchema, { ...hide, contact_phone: '' });
    assert.equal(body.contact_phone, undefined);
  });

  it('requires an email address', () => {
    assert.throws(
      () => parseRequestBody(hideRequestSchema, { ...hide, contact_email: undefined }),
      /contact_email/,
    );
    assert.throws(
      () => parseRequestBody(hideRequestSchema, { ...hide, contact_email: 'not-an-email' }),
      /contact_email must be an email address/,
    );
  });

  it('rejects phone numbers with letters or too few digits', () => {
    assert.throws(
      () => parseRequestBody(hideRequestSchema, { ...hide, contact_phone: 'soita minulle' }),
      /contact_phone/,
    );
    assert.throws(
      () => parseRequestBody(hideRequestSchema, { ...hide, contact_phone: '123' }),
      /contact_phone/,
    );
  });

  it('requires a reason of 1 to 2000 characters', () => {
    assert.throws(() => parseRequestBody(hideRequestSchema, { ...hide, reason: '   ' }), /reason/);
    assert.throws(
      () => parseRequestBody(hideRequestSchema, { ...hide, reason: 'x'.repeat(2001) }),
      /reason/,
    );
  });
});

describe('error report body', () => {
  it('accepts a bare message and an optional location', () => {
    const body = parseRequestBody(errorReportSchema, {
      message: 'Rivi puuttuu kartalta.',
      location: { x: 10.5, y: -3 },
    });
    assert.deepEqual(body.location, { x: 10.5, y: -3 });
  });

  it('rejects a non-finite location', () => {
    assert.throws(
      () => parseRequestBody(errorReportSchema, { message: 'x', location: { x: 'a', y: 1 } }),
      /location/,
    );
  });

  it('rejects an empty message', () => {
    assert.throws(() => parseRequestBody(errorReportSchema, { message: '' }), /message/);
  });
});

describe('staff decision body', () => {
  it('accept needs a verified owner', () => {
    assert.throws(
      () => parseRequestBody(hideDecisionSchema, { decision: 'accept' }),
      /verification/,
    );
    assert.throws(
      () =>
        parseRequestBody(hideDecisionSchema, {
          decision: 'accept',
          verification: 'not_verified',
        }),
      /verification/,
    );
    const ok = parseRequestBody(hideDecisionSchema, {
      decision: 'accept',
      verification: 'verified_by_phone',
    });
    assert.equal(ok.decision, 'accept');
  });

  it('decline needs no verification', () => {
    const ok = parseRequestBody(hideDecisionSchema, { decision: 'decline' });
    assert.equal(ok.decision, 'decline');
  });
});

describe('honeypot and size', () => {
  it('flags a non-empty website field only', () => {
    assert.equal(isHoneypotFilled({ website: 'http://spam.example' }), true);
    assert.equal(isHoneypotFilled({ website: '   ' }), false);
    assert.equal(isHoneypotFilled({}), false);
    assert.equal(isHoneypotFilled(undefined), false);
  });

  it('limits the body to 10 kB', () => {
    assert.equal(REQUEST_BODY_LIMIT, 10 * 1024);
    assert.equal(isOversized({ message: 'x' }), false);
    assert.equal(isOversized({ message: 'x'.repeat(REQUEST_BODY_LIMIT) }), true);
  });
});

describe('grave code shape', () => {
  it('accepts a well-formed code that need not exist', () => {
    assert.equal(requireGraveCodeShape('II.12.7.a'), 'II.12.7.a');
  });

  it('refuses a malformed code with 400', () => {
    assert.throws(
      () => requireGraveCodeShape('ei-koodi'),
      (err) => err.status === 400,
    );
  });
});
