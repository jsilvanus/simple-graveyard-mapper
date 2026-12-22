# Corner finder

`src/web/admin/core/cornerFinder.js` finds the four corners of a grave row from a rough rectangle.
The magic wand's drag uses it, and so do the AI row suggestions. It is plain JavaScript, runs in the
browser and has no dependencies.

## Method

Every possible outline in the rectangle is scored as a whole, and the best one wins. An outline is
two long lines and two ends. Its score adds up:

- ink along both long lines, less for a band of digits
- dividers at grave spacing just inside both long lines (the strip between two rows has none)
- ink at the ends, and long lines that stop there; a row without a printed end line can still end
- the grave count, when it is known
- how well the rectangle fits as a loose drag around the outline (about 9 px outside on each side)

The sides of the winner are then fitted to the middle of the printed lines.

`confident` means that no outline with other corners comes close.

## Measured (2026-12-22)

Against 48 rows drawn by hand in section 1 of one scanned map. A 49th drawn row lies over blank
ground and was left out. The method was made with 32 of the rows; 16 were set aside and used once, at
the end. The error is that of the worst corner. The rectangles were simulated drags: 4 to 20 px
loose, uneven, sometimes well into a neighbouring row, sometimes cutting in by up to 5 px.

| Set-aside rows, 20 drags each | Before | Now  | Now, count known |
| ----------------------------- | ------ | ---- | ---------------- |
| within 5 px                   | 9 %    | 63 % | 64 %             |
| within 10 px                  | 13 %   | 93 % | 97 %             |
| within 40 px                  | 30 %   | 99 % | 100 %            |
| confident                     | 30 %   | 65 % | 87 %             |
| confident, but over 10 px off | 72 %   | 2 %  | under 1 %        |

Many of the drawn rows are 3 to 4 px off the printed lines, all in the same direction, which matches
the offset of one of the map's background copies. With that offset allowed for, 81 % are within 5 px.

A drag takes about 0.05 s, and about 0.2 s for the longest rows.

## Known limits

- A rectangle around a part of a longer row: the finder may take one grave too many, up to the real
  end of the row. All four confident misses in the test were of this kind.
- Two rows separated by a wavy border: the long side may land on either edge of the border.
- A wrong grave count makes the answer worse than no count.
- Only one section of one map has been measured, and only with simulated drags.
