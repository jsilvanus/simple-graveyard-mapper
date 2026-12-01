/**
 * Undo/redo command stack for the editor. Pure: a command changes an xmldom
 * document through `do(doc)` and `undo(doc)`, which must be exact inverses.
 *
 * A command may carry a `mergeKey`. Consecutive commands with the same key
 * (for example arrow-key nudges) merge into one undo step.
 */

/**
 * @typedef {{ label: string, mergeKey?: string, do: (doc: any) => void, undo: (doc: any) => void }} Command
 */

export const DEFAULT_HISTORY_LIMIT = 100;

/**
 * @param {{ limit?: number }} [options]
 */
export function createHistory({ limit = DEFAULT_HISTORY_LIMIT } = {}) {
  /** @type {Command[]} */
  let undoStack = [];
  /** @type {Command[]} */
  let redoStack = [];
  /** @type {string | undefined} */
  let lastMergeKey;

  return {
    /**
     * Applies a command and records it. Clears the redo stack.
     * @param {Command} command
     * @param {any} doc
     */
    execute(command, doc) {
      command.do(doc);
      redoStack = [];
      const top = undoStack[undoStack.length - 1];
      if (command.mergeKey !== undefined && top && lastMergeKey === command.mergeKey) {
        undoStack[undoStack.length - 1] = mergeCommands(top, command);
      } else {
        undoStack.push(command);
        if (undoStack.length > limit) undoStack.shift();
      }
      lastMergeKey = command.mergeKey;
    },

    /** @param {any} doc @returns {boolean} true when something was undone */
    undo(doc) {
      const command = undoStack.pop();
      if (!command) return false;
      command.undo(doc);
      redoStack.push(command);
      lastMergeKey = undefined;
      return true;
    },

    /** @param {any} doc @returns {boolean} true when something was redone */
    redo(doc) {
      const command = redoStack.pop();
      if (!command) return false;
      command.do(doc);
      undoStack.push(command);
      lastMergeKey = undefined;
      return true;
    },

    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    /** @returns {number} */
    get size() {
      return undoStack.length;
    },
    /** Forgets all history, for example after a reload from the server. */
    clear() {
      undoStack = [];
      redoStack = [];
      lastMergeKey = undefined;
    },
  };
}

/**
 * Two commands as one: `do` runs both in order, `undo` reverses both.
 * @param {Command} first
 * @param {Command} second
 * @returns {Command}
 */
function mergeCommands(first, second) {
  return {
    label: first.label,
    mergeKey: first.mergeKey,
    do(doc) {
      first.do(doc);
      second.do(doc);
    },
    undo(doc) {
      second.undo(doc);
      first.undo(doc);
    },
  };
}
