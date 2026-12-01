import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { apiBaseFromScriptUrl, SLUG_PATTERN } from '../../../src/web/shared/apiBase.js';

describe('apiBaseFromScriptUrl', () => {
  it('derives the API base from the versioned embed script', () => {
    assert.equal(
      apiBaseFromScriptUrl('https://maps.example.org/embed/v1.js'),
      'https://maps.example.org/api/public',
    );
  });

  it('derives it from the latest alias', () => {
    assert.equal(
      apiBaseFromScriptUrl('https://maps.example.org/embed.js'),
      'https://maps.example.org/api/public',
    );
  });

  it('keeps a path prefix of the deployment', () => {
    assert.equal(
      apiBaseFromScriptUrl('https://host.example/sigma/embed/v1.js?cache=1'),
      'https://host.example/sigma/api/public',
    );
    assert.equal(
      apiBaseFromScriptUrl('https://host.example/sigma/embed.js'),
      'https://host.example/sigma/api/public',
    );
  });

  it('falls back to the origin for a script with another name', () => {
    assert.equal(
      apiBaseFromScriptUrl('https://host.example/static/widget.js'),
      'https://host.example/static/widget.js/api/public'.replace('/static/widget.js', ''),
    );
  });
});

describe('SLUG_PATTERN', () => {
  it('accepts lowercase slugs and rejects others', () => {
    assert.ok(SLUG_PATTERN.test('abc-123'));
    assert.ok(!SLUG_PATTERN.test('-abc'));
    assert.ok(!SLUG_PATTERN.test('ABC'));
    assert.ok(!SLUG_PATTERN.test('a/b'));
  });
});
