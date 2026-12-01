import { createLocalStorage } from './local.js';
import { createS3Storage } from './s3.js';

export { StorageError, assertKey } from './keys.js';

/**
 * Builds the storage driver named by configuration. Every driver exposes
 * put, get, head and delete with the same contract.
 *
 * @param {ReturnType<typeof import('../config.js').loadConfig>['storage']} storage
 */
export function createStorage(storage) {
  if (storage.driver === 's3') {
    return createS3Storage({ ...storage.s3 });
  }
  return createLocalStorage({ dir: storage.localDir });
}
