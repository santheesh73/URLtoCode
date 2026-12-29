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

## After phase 1, motion export

Same table, clean clone, 74 of 74 tests passed.

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | mirror | 99.99 / 100 | 99.99 / 100 | 99.99 / 100 |
| | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 99.69 / 100 | 100 / 100 | 100 / 100 |
| | mirror | 99.91 / 100 | 99.94 / 100 | 100 / 100 |
| | rebuild | 99.93 / 100 | 99.81 / 100 | 100 / 100 |

An earlier run of this phase failed: the interact rebuild had 99.40 on tablet pixels, with 100 on motion. Phase 1 does not change the rebuild. The pictures were taken when the scroll script happened to end, up to a few hundred milliseconds apart, so a slideshow that turns every 1.5 seconds could be on another slide. Copies now pause at the age at which the original paused, which brings them within about 12 ms. No threshold or tolerance changed.

## After phase 2, self-repair

Same table, clean clone, 76 of 76 tests passed in 1880 s. The suite is longer because the repair tests load a copy about 30 times. Repair is off by default, so these scores are without it.

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | mirror | 99.99 / 100 | 99.99 / 100 | 99.99 / 100 |
| | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 99.97 / 100 | 99.95 / 100 | 100 / 100 |
| | mirror | 99.99 / 100 | 99.87 / 100 | 100 / 100 |
| | rebuild | 99.94 / 100 | 99.72 / 100 | 100 / 100 |

## After phase 3, MCP server

Same table, clean clone, 80 of 80 tests passed in 2065 s.

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | mirror | 99.99 / 100 | 99.99 / 100 | 99.99 / 100 |
| | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 100 / 100 | 100 / 100 | 100 / 100 |
| | mirror | 99.99 / 100 | 99.91 / 100 | 100 / 100 |
| | rebuild | 99.93 / 100 | 99.78 / 100 | 100 / 100 |

## After phase 4, design tokens

Same table, clean clone. The full run passed 86 of 87 tests in 2084 s. The one that failed, gsap, was disturbed by other copies running on the same machine: the original matched itself only 99.11 on desktop motion. Run again on its own, the file passed, and its numbers are the ones below.

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | original vs. itself | 99.98 / 100 | 99.98 / 100 | 99.94 / 100 |
| | mirror | 99.98 / 100 | 99.99 / 100 | 99.99 / 100 |
| | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 99.63 / 100 | 99.96 / 100 | 100 / 100 |
| | mirror | 99.99 / 100 | 99.80 / 100 | 100 / 100 |
| | rebuild | 99.98 / 100 | 99.71 / 100 | 100 / 100 |

## After phase 5, React export

Same table, clean clone, 95 of 95 tests passed in 2632 s.

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | original vs. itself | 99.99 / 100 | 99.99 / 100 | 99.97 / 100 |
| | mirror | 99.99 / 100 | 99.99 / 100 | 99.99 / 100 |
| | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | original vs. itself | 100 / 100 | 99.93 / 100 | 100 / 100 |
| | mirror | 100 / 100 | 99.94 / 100 | 100 / 100 |
| | rebuild | 99.93 / 100 | 99.83 / 100 | 100 / 100 |

The built React projects, each next to a rebuild made from the same recording:

| Site | Build | Desktop | Tablet | Mobile |
|---|---|---|---|---|
| gsap | rebuild | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| | React | 99.99 / 100 | 99.98 / 100 | 99.99 / 100 |
| plain, motion | both | 100 / 100 | 100 / 100 | 100 / 100 |
| interact | rebuild | 99.94 / 100 | 99.86 / 100 | 100 / **94.73** |
| | React | 99.90 / 100 | 99.87 / 100 | 100 / 100 |

**One unexplained number:** the interact rebuild had 94.73 on mobile motion in that one comparison, below the target of 95, while the React project from the same recording had 100. The phone page has few checks, so a single one weighs about 5 points. It did not come back in 10 more comparisons, over 4 new recordings, and the cause is not known. The test did not print the mismatch and did not fail, because it only compared the two copies. It now also asks the rebuild for 99.5 and 95, and prints what differs.

**Changed on the way:** while wide content makes a phone zoom out, `innerHeight` is larger than the screen. Reveal lines of scripts that measure by the true screen were stored as odd fractions, such as 65% for a line at 75%, and could start late. They are now stored against the true screen. The verifier was not changed.

## After the first live sites

Full run in a clean clone: 94 of 96 tests passed. Pixel and motion targets were met on every fixture, but two tests of exported motion on the motion fixture failed.

**Known intermittent fault, not fixed:** on that fixture a hover spring is sometimes recorded wrongly (`pots-div-N-hover`), and a short GSAP export is sometimes 5.7 to 7.2% off its curve where 6% is allowed. The rebuild then has 97.36 to 98.68 on desktop motion instead of 100. Alternating runs of the same test file on the same machine: the commit before these changes failed 2 of 5, this one 2 of 5, and one more run of this one passed with 98.68. The changes are therefore not the cause.

**Fixed since:** the fault above had two causes.

- The recorder moved the mouse away the instant an animation stopped, before the library had stored its result. The way back then started as an interrupted movement (650 ms instead of 500). The recorder now waits from the end of the animation. 24 of 24 recordings were right afterwards.
- The export check started the GSAP code while its blank page was still loading, where frames bunch up. The code now starts once the page has settled. The limits (6%, 50 ms) are unchanged, and a finished state that flashes up before a load animation now fails.

That stricter check covers a real fault, now fixed: exported GSAP load animations without a delay showed the finished state for one frame. Exported GSAP files also place their scroll triggers correctly when they run after the page has loaded.

Full run in a clean clone: 97 of 97 tests passed. The motion test file also passed 6 of 6 repeats, just before the scroll trigger change.
