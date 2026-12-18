import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { publishMapEvent, subscribeToMap } from '../../src/server/maps/collaboration.js';

describe('map collaboration events', () => {
  it('delivers events only to subscribers for the same map', () => {
    const receivedA = [];
    const receivedB = [];
    const unsubscribeA = subscribeToMap('tenant-a', 'graveyard-a', (event) =>
      receivedA.push(event),
    );
    const unsubscribeB = subscribeToMap('tenant-a', 'graveyard-b', (event) =>
      receivedB.push(event),
    );

    publishMapEvent('tenant-a', 'graveyard-a', { type: 'map-changed', lock_version: 4 });

    assert.deepEqual(receivedA, [{ type: 'map-changed', lock_version: 4 }]);
    assert.deepEqual(receivedB, []);
    unsubscribeA();
    unsubscribeB();
  });

  it('stops delivering after unsubscribe', () => {
    const received = [];
    const unsubscribe = subscribeToMap('tenant-a', 'graveyard-a', (event) => received.push(event));
    unsubscribe();

    publishMapEvent('tenant-a', 'graveyard-a', { type: 'presence' });

    assert.deepEqual(received, []);
  });
});
