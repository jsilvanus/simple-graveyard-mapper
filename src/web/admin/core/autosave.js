/**
 * Autosave state machine for the working copy. Pure: timers and the save call
 * are injected, so the logic runs under node:test with fake timers.
 *
 * States:
 *  - `clean`    nothing unsaved
 *  - `dirty`    changes waiting for the debounce timer
 *  - `saving`   one request in flight (never two at once)
 *  - `conflict` the server answered 409: someone else saved. Autosave stops
 *               until the user chooses reload or keep mine.
 *  - `error`    the last save failed for another reason; retried by itself with
 *               backoff until a save succeeds, and at once on a change or when
 *               the caller asks (for example when the browser is back online)
 */

/**
 * @typedef {'clean' | 'dirty' | 'saving' | 'conflict' | 'error'} AutosaveStatus
 * @typedef {{ lock_version: number }} SaveResult
 */

export const DEFAULT_DEBOUNCE_MS = 2000;
/** After a failed save, retry by itself: 2 s, then doubling up to 30 s. */
export const RETRY_MIN_MS = 2000;
export const RETRY_MAX_MS = 30000;

/**
 * @param {{
 *   save: (lockVersion: number) => Promise<SaveResult>,
 *   lockVersion: number,
 *   debounceMs?: number,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (handle: unknown) => void,
 *   onChange?: (state: { status: AutosaveStatus, lockVersion: number, error?: unknown }) => void
 * }} options
 */
export function createAutosave({
  save,
  lockVersion,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (handle) => clearTimeout(/** @type {any} */ (handle)),
  onChange = () => {},
}) {
  /** @type {AutosaveStatus} */
  let status = 'clean';
  let version = lockVersion;
  let generation = 0; // bumped by every change
  let savedGeneration = 0;
  let timer = null;
  let inFlight = null;
  /** @type {unknown} */
  let lastError;
  let retryMs = 0;

  const set = (next, extra = {}) => {
    status = next;
    if (extra.error !== undefined) lastError = extra.error;
    onChange({ status, lockVersion: version, error: lastError });
  };

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  const schedule = () => {
    cancelTimer();
    timer = setTimer(() => {
      timer = null;
      void flush();
    }, debounceMs);
  };

  /** Retries a failed save after a growing pause, until one succeeds. */
  const scheduleRetry = () => {
    retryMs = retryMs ? Math.min(retryMs * 2, RETRY_MAX_MS) : RETRY_MIN_MS;
    cancelTimer();
    timer = setTimer(() => {
      timer = null;
      void flush();
    }, retryMs);
  };

  /** Runs one save if none is in flight and there is something to save. */
  async function flush() {
    if (inFlight) return inFlight;
    if (status === 'conflict') return undefined;
    if (generation === savedGeneration) {
      if (status !== 'clean') set('clean');
      return undefined;
    }
    cancelTimer();
    const startGeneration = generation;
    set('saving');
    inFlight = (async () => {
      try {
        const result = await save(version);
        version = result.lock_version;
        savedGeneration = startGeneration;
        lastError = null;
        retryMs = 0;
        if (generation !== savedGeneration) {
          set('dirty');
          schedule();
        } else {
          set('clean');
        }
      } catch (error) {
        const httpStatus = /** @type {any} */ (error)?.status;
        if (httpStatus === 409) {
          set('conflict', { error });
        } else {
          set('error', { error });
          scheduleRetry();
        }
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    /** Call after every change to the document. */
    markDirty() {
      generation += 1;
      if (status === 'conflict') return;
      set('dirty');
      schedule();
    },

    /** Saves now (for example before publishing). Waits for any save in flight. */
    async flushNow() {
      if (inFlight) await inFlight;
      await flush();
      return status;
    },

    /**
     * Resolves a conflict by taking the server's version. Used after a reload.
     * @param {number} newLockVersion
     */
    acceptServerVersion(newLockVersion, preserveDirty = false) {
      version = newLockVersion;
      cancelTimer();
      if (preserveDirty) {
        generation += 1;
        set('dirty');
        schedule();
      } else {
        savedGeneration = generation;
        set('clean');
      }
    },

    /**
     * Resolves a conflict by keeping this copy: adopts the server's current
     * lock version and saves at once. The caller confirms with the user first.
     * @param {number} newLockVersion
     */
    async keepMine(newLockVersion) {
      version = newLockVersion;
      generation += 1; // force a save even if the copy looked clean
      if (status === 'conflict') set('dirty');
      await flush();
      return status;
    },

    /** Stops timers. Call when the editor unmounts. */
    dispose() {
      cancelTimer();
    },

    /** The error from the last failed save, or null after a save succeeds. */
    get lastError() {
      return lastError;
    },
    get status() {
      return status;
    },
    get lockVersion() {
      return version;
    },
    get hasUnsaved() {
      return generation !== savedGeneration;
    },
  };
}
