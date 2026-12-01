import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cardLines } from '../../../src/web/shared/search.js';

describe('locate card text', () => {
  it('says the code is not on the map when there is no locate result', () => {
    assert.deepEqual(cardLines(null), ['sijainti ei ole kartalla']);
  });

  it('shows the place alone for one manual or single burial', () => {
    assert.deepEqual(
      cardLines({ place: 12, slot: null, point_kind: 'manual', burials_at_place: 1 }),
      ['Tämä rivi, katso hauta 12'],
    );
  });

  it('adds the slot, the estimate note and the burial count when they apply', () => {
    assert.deepEqual(
      cardLines({ place: 7, slot: 'a', point_kind: 'estimated', burials_at_place: 2 }),
      ['Tämä rivi, katso hauta 7a', 'arvioitu sijainti', '2 haudattua tässä'],
    );
  });
});
