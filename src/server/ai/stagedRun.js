/**
 * The three stages of an MCP run, as pure steps: find, read, check. Each stage is a batch
 * of images. When every image of a batch has an answer, the next batch is planned from
 * the answers (rowPlan.js nextCrops). Nothing here touches the database or the tiles, so
 * the same steps run when an answer is stored and in tests.
 *
 * A plan (stored with the run) is:
 *   { stage, batchStart, roundsByRow, picture, section, inkCells, maxCrops, budgetHit }
 * stage: 'find' | 'read' | 'check' | 'done'. batchStart: the first image of the current
 * batch. Images are only ever appended, so numbers never change.
 */
import { mergeCropResults, keepInSection } from './merge.js';
import { boxOf, nextCrops } from './rowPlan.js';

/** What the AI does next, per stage. Shown in every answer of a staged run. */
export const NEXT_STEP = {
  find: 'Read each image in this batch and report the grave rows you see, roughly. Then read the next images.',
  read: 'Read each image in this batch. Report every grave row you see, whole, with its four corners in that image. Mark a row cut_off only when its end is cut by the image edge.',
  check:
    'Read the images in this batch the same way. They show dark marks that no earlier image held whole.',
  done: 'The run is finished. Tell the person, and point them to the map editor to review the rows.',
};

const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
const has = (answers, i) => Object.hasOwn(answers, String(i));

/** The answered images below `upTo`, as merge input. Answers are in unscaled crop pixels. */
function resultsOf(crops, answers, upTo = crops.length) {
  const out = [];
  for (let i = 0; i < upTo; i += 1) {
    if (has(answers, i))
      out.push({ crop: crops[i], kind: crops[i].kind, rows: answers[String(i)] });
  }
  return out;
}

/** Suggestions as rows for rowPlan: background corners as points. */
function backgroundRows(suggestions) {
  return suggestions.map((r) => ({
    id: r.id,
    corners: r.corners.map(([x, y]) => ({ x, y })),
    cut_off: r.cut_off,
  }));
}

/** Rough rows from the find images, moved into background pixels. */
function findTargets(crops, answers, batch) {
  const targets = [];
  for (const i of batch) {
    if (crops[i].kind !== 'find') continue;
    for (const row of answers[String(i)] ?? []) {
      targets.push({
        id: `t${targets.length + 1}`,
        corners: row.corners.map(([x, y]) => ({ x: x + crops[i].x, y: y + crops[i].y })),
      });
    }
  }
  return targets;
}

/** Rows of the current batch whose centre lies in no row found before the batch. */
function newTargets(before, after) {
  const boxes = before.map((r) => boxOf(r.corners.map(([x, y]) => ({ x, y }))));
  return after
    .filter(({ corners }) => {
      const cx = corners.reduce((s, [x]) => s + x, 0) / corners.length;
      const cy = corners.reduce((s, [, y]) => s + y, 0) / corners.length;
      return !boxes.some((b) => cx >= b.minX && cx <= b.maxX && cy >= b.minY && cy <= b.maxY);
    })
    .map((r) => ({ id: r.id, corners: r.corners.map(([x, y]) => ({ x, y })) }));
}

/**
 * Moves the run on after one answer was stored. Call it after every stored answer; it
 * does nothing until the current batch is complete.
 *
 * @param {{ plan: object, crops: object[], answers: Record<string, object[]> }} state
 * @returns {{ plan: object, crops: object[], answers: object, suggestions: object[],
 *   finished: boolean, batchDone: boolean }}
 */
export function advanceStaged({ plan, crops, answers }) {
  const batch = range(plan.batchStart, crops.length);
  const batchDone = batch.every((i) => has(answers, i));
  const results = resultsOf(crops, answers);
  const interim = keepInSection(mergeCropResults(results, { joinCut: false }), plan.section);
  if (!batchDone) {
    return { plan, crops, answers, suggestions: interim, finished: false, batchDone: false };
  }
  const before = keepInSection(
    mergeCropResults(resultsOf(crops, answers, plan.batchStart), { joinCut: false }),
    plan.section,
  );
  let targets = [];
  if (plan.stage === 'find') targets = findTargets(crops, answers, batch);
  if (plan.stage === 'check') targets = newTargets(before, interim);
  // An empty batch moves on to the next stage; the run ends only after the check stage adds nothing.
  let state = plan.stage;
  let next;
  for (;;) {
    next = nextCrops({
      section: plan.section,
      picture: plan.picture,
      stage: state,
      crops,
      targets,
      rows: backgroundRows(interim),
      inkCells: plan.inkCells,
      roundsByRow: plan.roundsByRow,
      maxCrops: plan.maxCrops,
    });
    if (next.add.length > 0 || state === 'check' || state === 'done') break;
    state = next.stage;
    targets = [];
  }
  if (next.add.length === 0) {
    // Last pass: pieces that were kept apart may now join, as in the old path.
    const suggestions = keepInSection(mergeCropResults(results, { joinCut: true }), plan.section);
    return {
      plan: { ...plan, stage: 'done', budgetHit: Boolean(plan.budgetHit || next.budgetHit) },
      crops,
      answers,
      suggestions,
      finished: true,
      batchDone: true,
    };
  }
  return {
    plan: {
      ...plan,
      batchStart: crops.length,
      stage: next.stage,
      roundsByRow: next.roundsByRow ?? plan.roundsByRow,
      budgetHit: Boolean(plan.budgetHit || next.budgetHit),
    },
    crops: [...crops, ...next.add],
    answers,
    suggestions: interim,
    finished: false,
    batchDone: true,
  };
}

/**
 * The rows of an answer, as stored: the AI answers in image pixels, and stored rows are in
 * unscaled crop pixels, so each corner is divided by the crop's scale.
 */
export function storedRowsOf(crop, rows) {
  const scale = crop.scale ?? 1;
  if (scale === 1) return rows;
  return rows.map((r) => ({ ...r, corners: r.corners.map(([x, y]) => [x / scale, y / scale]) }));
}

/**
 * What an answer returns: where the run is, which image is next, the image count (an
 * estimate until the run is finished) and what the AI does next.
 */
export function stagedSummary({ plan, crops, answers, finished, unchanged = false }) {
  const pending = finished
    ? null
    : (range(plan.batchStart, crops.length).find((i) => !has(answers, i)) ?? null);
  return {
    crops_done: Object.keys(answers).length,
    crops_total: crops.length,
    next: pending,
    finished,
    unchanged,
    stage: plan.stage,
    images_total_estimate: crops.length,
    total_is_estimate: !finished,
    // The run stopped at the image limit: the rows in the rest of the section were not read.
    incomplete: Boolean(finished && plan.budgetHit),
    next_step: unchanged
      ? `This answer was already stored, so nothing changed. Continue with image ${pending ?? 'none'}.`
      : finished && plan.budgetHit
        ? 'The run reached its image limit before the whole section was read. The rows that were not read are missing; map that part of the section in another run.'
        : NEXT_STEP[plan.stage],
  };
}
