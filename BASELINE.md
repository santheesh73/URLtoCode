# Baseline

Scores before motion export, self-repair, the MCP server, design tokens and the React export were added. Every later phase is compared with this table.

- Commit: `0ee65c1`, clean clone, `npm ci`, `npm test`: 61 passed, 0 failed, 769 s
- Date: 2026-12-27
- Each cell is pixels / motion in percent, rounded down

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | original vs. itself | 99.99 / 100 | 99.99 / 100 | 99.97 / 100 |
| | mirror | 99.99 / 100 | 99.99 / 100 | 100 / 100 |
| | rebuild | 99.98 / 100 | 99.98 / 100 | 99.95 / 100 |
| plain | original vs. itself | 100 / 100 | 100 / 100 | 100 / 100 |
| | mirror | 100 / 100 | 100 / 100 | 100 / 100 |
| | rebuild | 100 / 100 | 100 / 100 | 100 / 100 |
| motion | original vs. itself | 100 / 100 | 100 / 100 | 100 / 100 |
| | mirror | 100 / 100 | 100 / 100 | 100 / 100 |
| | rebuild | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 99.98 / 100 | 100 / 100 | 100 / 100 |
| | mirror | 99.98 / 100 | 100 / 100 | 100 / 100 |
| | rebuild | 99.94 / 100 | 99.98 / 100 | 100 / 100 |
| interact/inner.html | all three | 100 / 100 | 100 / 100 | 100 / 100 |

## Noise between runs of the same code

- gsap: the rebuild's tablet motion was 99.01 in two earlier runs and 100 in this one.
- interact: the original has matched itself between 99.83 and 100 on pixels, because its slideshow, film and typed text keep moving.

A later score inside these ranges is not a regression.

## Fixed before this table was taken

The first check, at `fc8cd92`, passed its tests, but the interact rebuild had 99.45 on tablet pixels, below the target of 99.5. Its test only asked for 99.

- **Cause:** the verifier watched each page for as long as that page's own timers asked for. The rebuild runs a whole slideshow round on one timer, so it was watched 5 seconds longer and photographed at another moment of the show. The pictures differed, although the motion was the same.
- **Fix:** copies now start the scroll script at the same age as the original did. No tolerance or threshold was relaxed. The interact test now asks for 99.5 as well.
