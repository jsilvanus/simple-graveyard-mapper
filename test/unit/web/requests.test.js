import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../../../src/web/shared/api.js';
import { bodyFromValues, failureText } from '../../../src/web/shared/requests.js';

describe('request form bodies', () => {
  it('builds a hide request, dropping an empty phone and keeping the honeypot empty', () => {
    const body = bodyFromValues(
      'hide',
      {
        grave_code: 'II.12.7',
        reason: '  Perheen pyyntö  ',
        contact_email: ' omistaja@example.org ',
        contact_phone: '',
        website: '',
      },
      { graveCode: 'II.12.7' },
    );
    assert.deepEqual(body, {
      website: '',
      grave_code: 'II.12.7',
      reason: 'Perheen pyyntö',
      contact_email: 'omistaja@example.org',
    });
  });

  it('keeps the phone when it is given', () => {
    const body = bodyFromValues('hide', {
      reason: 'x',
      contact_email: 'a@b.fi',
      contact_phone: '040 1234',
    });
    assert.equal(body.contact_phone, '040 1234');
  });

  it('builds an error report from the card code or a general report without one', () => {
    const onCard = bodyFromValues(
      'error',
      { message: 'Rivi väärin', contact_email: '' },
      { graveCode: 'III.2.3', location: { x: 1.2, y: 3 } },
    );
    assert.deepEqual(onCard, {
      website: '',
      grave_code: 'III.2.3',
      location: { x: 1.2, y: 3 },
      message: 'Rivi väärin',
    });
    const general = bodyFromValues('error', { message: 'Kartta ei lataudu' }, { graveCode: null });
    assert.equal(general.grave_code, undefined);
    assert.equal(general.contact_email, undefined);
  });

  it('carries the honeypot value so the server can drop the submission', () => {
    const body = bodyFromValues('error', { message: 'x', website: 'http://spam.example' });
    assert.equal(body.website, 'http://spam.example');
  });
});

describe('failure text', () => {
  it('explains rate limiting, bad input and anything else', () => {
    assert.equal(
      failureText(new ApiError(429, 'Too many requests')),
      'Lähetyksiä on tehty liian monta. Yritä myöhemmin uudelleen.',
    );
    assert.equal(
      failureText(new ApiError(400, 'message is required')),
      'Tarkista lomakkeen tiedot.',
    );
    assert.equal(
      failureText(new TypeError('network')),
      'Lähettäminen epäonnistui. Yritä myöhemmin uudelleen.',
    );
  });
});
