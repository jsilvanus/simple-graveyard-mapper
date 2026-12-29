import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSuggestion } from '../../../src/web/admin/core/aiSuggestions.js';

const suggestion = {
  graves: 3,
  number_low: 1,
  number_high: 2,
  certainty: 'high',
  cut_off: true,
  first_grave: 'left',
  corners: [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 300, y: 60 },
    { x: 0, y: 60 },
  ],
};

test('a start change clears only start_unknown; the other review reasons stay', () => {
  const unknown = reviewSuggestion({
    suggestion: { ...suggestion, first_grave: null },
    dividerCount: 2,
    startKnown: false,
  });
  assert.ok(unknown.reasons.includes('start_unknown'));
  const known = reviewSuggestion({
    suggestion: { ...suggestion, first_grave: 'right' },
    dividerCount: 2,
    startKnown: true,
  });
  assert.ok(!known.reasons.includes('start_unknown'));
  assert.ok(known.reasons.includes('count_differs'), 'count differs from the divider count');
  assert.ok(known.reasons.includes('cut_off'), 'the row is cut off');
});
