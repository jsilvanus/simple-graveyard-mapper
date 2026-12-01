import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderTdmNotice, splitAroundEmail } from '../../../src/web/shared/tdmNotice.js';

/**
 * A minimal DOM: enough to check that text lands in text nodes and links, and
 * that nothing is parsed as markup. A tag is an object with children.
 */
function fakeDocument() {
  const make = (type, extra = {}) => ({
    type,
    children: [],
    attributes: {},
    textContent: '',
    className: '',
    append(...nodes) {
      this.children.push(...nodes);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    ...extra,
  });
  return {
    createElement: (tag) => make(tag),
    createTextNode: (value) => ({ type: '#text', textContent: value, children: [] }),
  };
}

describe('splitAroundEmail', () => {
  it('returns the whole text when there is no address', () => {
    assert.deepEqual(splitAroundEmail('Pyydä hautatietoja.', null), [
      { type: 'text', value: 'Pyydä hautatietoja.' },
    ]);
  });

  it('splits around the address and keeps the text around it', () => {
    assert.deepEqual(splitAroundEmail('Pyydä: a@b.test.', 'a@b.test'), [
      { type: 'text', value: 'Pyydä: ' },
      { type: 'email', value: 'a@b.test' },
      { type: 'text', value: '.' },
    ]);
  });

  it('splits every occurrence and leaves no empty pieces', () => {
    assert.deepEqual(splitAroundEmail('a@b.test a@b.test', 'a@b.test'), [
      { type: 'email', value: 'a@b.test' },
      { type: 'text', value: ' ' },
      { type: 'email', value: 'a@b.test' },
    ]);
  });

  it('does not split when the address is absent from the text', () => {
    assert.deepEqual(splitAroundEmail('Ei osoitetta.', 'x@y.test'), [
      { type: 'text', value: 'Ei osoitetta.' },
    ]);
  });
});

describe('renderTdmNotice', () => {
  it('sets tenant text as text, never as markup', () => {
    const hostile = '<img src=x onerror="alert(1)"><script>bad()</script>';
    const aside = renderTdmNotice(fakeDocument(), { text: hostile, request: null, email: null });
    assert.equal(aside.type, 'aside');
    assert.equal(aside.children.length, 1);
    const [paragraph] = aside.children;
    assert.equal(paragraph.textContent, hostile);
    assert.equal(paragraph.children.length, 0);
    assert.equal(Object.keys(paragraph.attributes).length, 0);
  });

  it('links only the rights holder address, as a mailto link', () => {
    const aside = renderTdmNotice(fakeDocument(), {
      text: 'Teksti.',
      request: 'Pyydä: rights@example.test.',
      email: 'rights@example.test',
    });
    const requestParagraph = aside.children[1];
    const [before, link, after] = requestParagraph.children;
    assert.equal(before.textContent, 'Pyydä: ');
    assert.equal(link.type, 'a');
    assert.equal(link.attributes.href, 'mailto:rights@example.test');
    assert.equal(link.textContent, 'rights@example.test');
    assert.equal(after.textContent, '.');
  });

  it('renders no request paragraph when there is no request', () => {
    const aside = renderTdmNotice(fakeDocument(), { text: 'Teksti.', request: null });
    assert.equal(aside.children.length, 1);
  });
});
