/**
 * Storage keys are relative, slash-separated paths made of safe characters.
 * Both drivers check every key here, so a key can never leave the storage root.
 */

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*){0,19}$/;

export class StorageError extends Error {
  /** @param {string} message @param {{ code?: string }} [options] */
  constructor(message, { code = 'storage' } = {}) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

/**
 * @param {unknown} key
 * @returns {string} the key, when it is valid
 */
export function assertKey(key) {
  if (
    typeof key !== 'string' ||
    key.length > 500 ||
    !KEY_PATTERN.test(key) ||
    key.endsWith('.mime') ||
    key.split('/').some((segment) => segment === '..')
  ) {
    throw new StorageError('invalid storage key', { code: 'invalid_key' });
  }
  return key;
}
