const subscribers = new Map();

function keyFor(tenantId, graveyardId) {
  return `${tenantId}:${graveyardId}`;
}

export function subscribeToMap(tenantId, graveyardId, listener) {
  const key = keyFor(tenantId, graveyardId);
  let listeners = subscribers.get(key);
  if (!listeners) {
    listeners = new Set();
    subscribers.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) subscribers.delete(key);
  };
}

export function publishMapEvent(tenantId, graveyardId, event) {
  const listeners = subscribers.get(keyFor(tenantId, graveyardId));
  if (!listeners) return;
  for (const listener of [...listeners]) listener(event);
}
