/**
 * The rule texts that the agent's text (agentInstructions.js) and the MCP instructions
 * (mcpInstructions.js) share: the rules of a crop, the rules for this job and the answer's
 * shape. One place, so the two texts cannot drift apart. The rules about tools and files
 * are the agent's alone: an MCP client needs none. Pure constants.
 */
import { SHARED_RULES } from './prompt.js';

export const CROP_RULES = `## The rules of a crop

${SHARED_RULES}

Corners and all coordinates are in this crop's pixels: the top left of the image is
[0, 0]. A corner may lie a little outside the image (up to 5 pixels); further out, the row
is dropped. A row that continues past the edge of the crop ends at that edge: its corners
lie on the edge and it has \`"cut_off": true\`. A row whose end line lies exactly on the edge of
the crop is not cut off. A row that shows in two crops is reported in each crop where it meets
the two-cell rule; the server joins the pieces. Do not leave it out of a crop because the
neighbouring crop has it.

`;

export const JOB_RULES = `## Rules for this job

These come from a trial on a real plan. The counts were right; the misses were partial
and stepped rows, and strips were split or joined wrongly.

- One strip of cells is one row, even when one line in it is thicker than the others.
- Two strips with a gap or a step between them are two rows.
- Report partial, short and stepped rows too, when they meet the two-cell rule. Give them certainty low.
`;

/** For an agent with a shell only: it can draw, fit lines and enlarge a file. */
const AGENT_TOOL_RULES = `- Corners: first place the four corners by eye. If you have the tools, fit a straight line to the dark pixels along each side and take each corner where the fitted lines of neighbouring sides cross. This is better than the eye alone.
- When cells are hard to count, zoom in: crop and enlarge the PNG with a tool you have
  (for example Python with Pillow, or ImageMagick if it is installed), and read the
  enlarged picture. Give the corners in the original image's pixels, not the enlarged ones.
`;

export const ANSWER_RULES = `## The answer

The answer is one JSON object. An image with no rows has \`"rows": []\`. The example has
two rows: the first leans about 8 degrees, the second about 1 degree.

\`\`\`json
{
  "rows": [
    {
      "corners": [[120.0, 400.0], [813.2, 497.4], [804.9, 556.8], [111.7, 459.4]],
      "graves": 10,
      "label": "13",
      "number_low": 1,
      "number_high": 10,
      "first_grave": "left",
      "certainty": "high",
      "cut_off": false
    },
    {
      "corners": [[120.0, 120.0], [819.9, 132.2], [818.9, 192.2], [118.9, 180.0]],
      "graves": 12,
      "label": "14A",
      "number_low": 1,
      "number_high": 12,
      "first_grave": "left",
      "certainty": "high",
      "cut_off": false
    }
  ]
}
\`\`\`

Every field is required. \`corners\` is a list of four points, each [x, y] with numbers.
\`graves\` is an integer, \`label\`, \`number_low\` and \`number_high\` are a string, an integer
or null, \`first_grave\` is one of left, right, top, bottom, unknown, and \`certainty\` is one
of high, medium, low. A label is at most two letters, up to four digits and one letter
(for example \`13\` or \`14A\`), or a Roman numeral from I to XXXIX with an optional letter (for
example \`XII\` or \`XIIa\`); otherwise null. Use null for a label or a number you cannot read.
Do not add other fields.

`;

export const RULES_FOR_CROPS_AND_ANSWER = `${CROP_RULES}${JOB_RULES}${AGENT_TOOL_RULES}
${ANSWER_RULES}`;
