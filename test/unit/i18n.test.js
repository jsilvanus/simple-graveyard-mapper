// Translation catalogues and language resolution (P12e).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { strings as fi } from '../../src/web/shared/i18n/fi.js';
import { strings as sv } from '../../src/web/shared/i18n/sv.js';
import { strings as en } from '../../src/web/shared/i18n/en.js';
import { t, formatDate, catalogue, hasKey } from '../../src/web/shared/i18n/index.js';
import {
  langFromAcceptLanguage,
  langFromCookie,
  normalizeLang,
  parseAcceptLanguage,
  resolveLang,
} from '../../src/web/shared/i18n/resolve.js';

const placeholders = (text) => (text.match(/\{\w+\}/g) ?? []).slice().sort().join(',');

describe('catalogue parity', () => {
  for (const [name, table] of [
    ['sv', sv],
    ['en', en],
  ]) {
    it(`${name} has exactly the keys of fi`, () => {
      assert.deepEqual(Object.keys(table).sort(), Object.keys(fi).sort());
    });

    it(`${name} uses the same placeholders as fi for every key`, () => {
      for (const key of Object.keys(fi)) {
        assert.equal(placeholders(table[key]), placeholders(fi[key]), key);
      }
    });

    it(`${name} has no empty strings`, () => {
      for (const [key, value] of Object.entries(table)) {
        assert.ok(value.trim() !== '', key);
      }
    });
  }
});

describe('t()', () => {
  it('translates and fills placeholders in the chosen language', () => {
    assert.equal(t('search.count', { n: 3 }, 'sv'), 'Sökresultat: 3');
    assert.equal(t('search.count', { n: 3 }, 'en'), 'Search results: 3');
    assert.equal(t('search.count', { n: 3 }, 'fi'), 'Hakutuloksia: 3');
  });

  it('falls back to Finnish for an unknown language', () => {
    assert.equal(t('signIn', undefined, 'de'), fi.signIn);
  });

  it('returns the key when no catalogue has it', () => {
    assert.equal(t('no.such.key', undefined, 'sv'), 'no.such.key');
  });

  it('exposes the catalogue and key checks', () => {
    assert.equal(catalogue('en'), en);
    assert.equal(hasKey('layer.trees'), true);
    assert.equal(hasKey('layer.nothing'), false);
  });
});

describe('formatDate()', () => {
  it('formats in each language locale', () => {
    const value = new Date(Date.UTC(2026, 3, 12, 12));
    assert.equal(formatDate(value, 'fi'), '12.4.2026');
    assert.equal(formatDate(value, 'en'), '12/04/2026');
    assert.ok(formatDate(value, 'sv').includes('2026'));
  });
});

describe('language detection', () => {
  it('normalises tags to the primary subtag', () => {
    assert.equal(normalizeLang('sv-FI'), 'sv');
    assert.equal(normalizeLang('EN_gb'), 'en');
    assert.equal(normalizeLang('de'), null);
    assert.equal(normalizeLang(['sv']), null);
  });

  it('orders Accept-Language by q-value, then by header order', () => {
    assert.deepEqual(parseAcceptLanguage('en;q=0.5, sv-FI, fi;q=0.8'), ['sv-FI', 'fi', 'en']);
    assert.deepEqual(
      parseAcceptLanguage('de;q=0, *;q=0.1, sv;q=abc'),
      ['de'].filter(() => false),
    );
    assert.deepEqual(parseAcceptLanguage(''), []);
  });

  it('picks the first supported Accept-Language value', () => {
    assert.equal(langFromAcceptLanguage('de-DE, sv-FI;q=0.9, en;q=0.8'), 'sv');
    assert.equal(langFromAcceptLanguage('de, fr'), null);
  });

  it('reads the sigma_lang cookie among others', () => {
    assert.equal(langFromCookie('a=1; sigma_lang=en; b=2'), 'en');
    assert.equal(langFromCookie('sigma_lang=xx'), null);
    assert.equal(langFromCookie('other=sv'), null);
  });

  it('applies the order: query, cookie, embed, Accept-Language, Finnish', () => {
    const all = {
      query: 'en',
      cookie: 'sigma_lang=sv',
      embedLang: 'sv',
      acceptLanguage: 'fi',
    };
    assert.equal(resolveLang(all), 'en');
    assert.equal(resolveLang({ ...all, query: undefined }), 'sv');
    assert.equal(resolveLang({ ...all, query: undefined, cookie: null }), 'sv');
    assert.equal(
      resolveLang({ query: undefined, cookie: null, embedLang: 'bad', acceptLanguage: 'en-US' }),
      'en',
    );
    assert.equal(resolveLang({ query: 'xx', cookie: 'nope' }), 'fi');
    assert.equal(resolveLang({}), 'fi');
  });
});
