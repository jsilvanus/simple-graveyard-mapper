import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  escapeHtml,
  PUBLIC_PAGE_CSP,
  renderPublicPage,
} from '../../../src/server/routes/publicPages.js';
import { entryAssets } from '../../../src/server/web/manifest.js';

describe('renderPublicPage', () => {
  const html = renderPublicPage({
    baseUrl: 'https://maps.example.test/prefix',
    tenant: 'parish',
    graveyard: 'main',
    name: 'Ylä & "Ala" <hautausmaa>',
    entry: { file: 'assets/public-abc123.js', css: [] },
    tdmPolicy: 'https://maps.example.test/prefix/api/public/parish/tdm-policy.json',
  });

  it('escapes the graveyard name in the title, OG tags and data attributes', () => {
    assert.match(html, /<title>Ylä &amp; &quot;Ala&quot; &lt;hautausmaa&gt; · Sigma<\/title>/);
    assert.match(html, /og:title" content="Ylä &amp; &quot;Ala&quot; &lt;hautausmaa&gt;"/);
    assert.ok(!html.includes('<hautausmaa>'));
  });

  it('references the public bundle under BASE_URL and has no inline script or style', () => {
    assert.match(
      html,
      /<script type="module" src="https:\/\/maps\.example\.test\/prefix\/assets\/public-abc123\.js"><\/script>/,
    );
    assert.ok(!/<script(?![^>]*\bsrc=)/.test(html));
    assert.ok(!html.includes('<style'));
    assert.ok(!/\sstyle="/.test(html));
  });

  it('carries the TDM reservation and the tenant policy as meta tags', () => {
    assert.match(html, /<meta name="tdm-reservation" content="1">/);
    assert.match(
      html,
      /<meta name="tdm-policy" content="https:\/\/maps\.example\.test\/prefix\/api\/public\/parish\/tdm-policy\.json">/,
    );
  });

  it('points the viewer at the public API', () => {
    assert.match(html, /data-api-base="https:\/\/maps\.example\.test\/prefix\/api\/public"/);
    assert.match(html, /data-tenant="parish" data-graveyard="main"/);
  });

  it('adds stylesheets listed by the manifest', () => {
    const withCss = renderPublicPage({
      baseUrl: '',
      tenant: 'a',
      graveyard: 'b',
      name: 'n',
      entry: { file: 'assets/p.js', css: ['assets/p.css'] },
    });
    assert.match(withCss, /<link rel="stylesheet" href="\/assets\/p\.css">/);
  });
});

describe('PUBLIC_PAGE_CSP', () => {
  it('allows same-origin scripts and styles only, and framing from anywhere', () => {
    assert.match(PUBLIC_PAGE_CSP, /script-src 'self'/);
    assert.match(PUBLIC_PAGE_CSP, /style-src 'self'/);
    assert.match(PUBLIC_PAGE_CSP, /frame-ancestors \*/);
    assert.match(PUBLIC_PAGE_CSP, /style-src 'self' 'unsafe-inline'/);
  });
});

describe('escapeHtml', () => {
  it('escapes the five special characters', () => {
    assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('entryAssets', () => {
  it('returns the file and CSS of a manifest entry, or null', () => {
    const manifest = { 'public/main.js': { file: 'assets/public-1.js', css: ['assets/x.css'] } };
    assert.deepEqual(entryAssets(manifest, 'public/main.js'), {
      file: 'assets/public-1.js',
      css: ['assets/x.css'],
    });
    assert.equal(entryAssets(manifest, 'missing.js'), null);
    assert.equal(entryAssets(null, 'public/main.js'), null);
  });
});
