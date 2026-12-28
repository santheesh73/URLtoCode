# TwinFrame

TwinFrame copies a public web page from its URL, including its motion, and measures how close the copy is to the original.

You get a folder and a zip with two copies you can run, and a report.

| Build | What it is | Good for |
|---|---|---|
| **mirror** | The original HTML, CSS and scripts, running offline from captured files | Highest fidelity. All scripts keep working |
| **rebuild** | Clean HTML and CSS without the original scripts. Motion, menus, tabs and slideshows are replayed by one small runtime | Readable, editable code |

The rebuild stores motion as numbers. TwinFrame watches an animation run, then writes back what it was, for example "700 ms, power2.out, 120 ms stagger".

**Copy only sites you own or have permission to copy.** Text, images, fonts and code on a page usually belong to someone.

## Install

You need Node 20.19 or newer.

```bash
npm install
```

```bash
npx playwright install chromium
```

## Use it from the command line

```bash
node bin/twinframe.js https://your-site.example/
```

| Option | Meaning |
|---|---|
| `--mode both\|mirror\|rebuild` | What to build. Default: `both` |
| `--pages N` | Copy up to N pages of the same site. Login, logout, cart and checkout links are skipped |
| `--out DIR` | Output folder. Default: `twinframe-out` |
| `--fast` | Record and check motion on desktop only |
| `--no-verify` | Skip the comparison with the original |
| `--no-baseline` | Skip comparing the original with itself |
| `--repair` | Try to fix what the comparison finds. See [Repair](#repair) |
| `--react` | Also write a Vite project with React components. See [React project](#react-project) |
| `--export css,gsap,motion` | Also write the motion as code. See [Take the motion with you](#take-the-motion-with-you) |
| `--headed` | Show the browser |
| `--channel NAME` | Use an installed browser, for example `chrome` |
| `--user-agent TEXT` | Send this user agent |
| `--timeout SECONDS` | Time limit for opening the page. Default: 45 |

The exit code is not zero when a page could not be copied or checked. The message says why.

To run a copy:

```bash
node twinframe-out/<name>/mirror/serve.mjs
```

## Use the web interface

```bash
npm start
```

Then open http://127.0.0.1:4747. Each copy opens on its own port, so its scripts cannot touch the interface.

| Variable | Default | Meaning |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `4747` | Where the interface listens |
| `TWINFRAME_OUT` | `twinframe-out/runs` | Where runs are stored |
| `TWINFRAME_PASSWORD` | none on this computer | Password for the interface and the opened copies. Any user name works |
| `TWINFRAME_BLOCK_PRIVATE` | on for the server, off for the command line | `1` refuses private, loopback, link-local and metadata addresses. `0` allows them |
| `TWINFRAME_ALLOWED_HOSTS` | none | Extra host names the interface answers to, separated by commas |
| `TWINFRAME_COPY_PORTS` | any free port | Port range for opened copies, for example `4750-4759` |
| `TWINFRAME_MAX_JOBS`, `TWINFRAME_MAX_QUEUE` | `1`, `5` | Runs at the same time, and runs that may wait |
| `TWINFRAME_MAX_PAGES` | `5` | Most pages per run |
| `TWINFRAME_JOB_TIMEOUT` | `1200` | Seconds before a run is stopped |

`GET /healthz` answers 200 while the server accepts work. `SIGTERM` stops running jobs and closes the server.

### Docker

```bash
docker build -t twinframe .
```

```bash
docker run --init --ipc=host -p 127.0.0.1:4747:4747 -p 127.0.0.1:4750-4759:4750-4759 -v twinframe:/data twinframe
```

If the server listens on more than this computer, as it does in Docker, it always asks for a password. Without `TWINFRAME_PASSWORD` it makes one up and prints it in its log. Use HTTPS in front of it before you let other people reach it, and set `TWINFRAME_ALLOWED_HOSTS` to its public name.

## Take the motion with you

Every row of the motion table in the report has a "Copy code" menu with CSS, GSAP and Motion for React, and "Download all" saves the whole screen size as files. The same files come from the command line:

```bash
node bin/twinframe.js https://your-site.example/ --export css,gsap,motion
```

They land in `export/<screen size>/`: `motion.css` with `motion-css.js` for effects that start on scrolling, `motion-gsap.js`, `motion.jsx`, and `motion.json` with the animations in neutral form. Further pages go to `export/page-2/` and so on. GSAP code needs `gsap`, React code needs `motion`.

```js
// card-reveal: Starts when the top of the first element reaches 80% of the screen height.
// Not exact: measured from the page, 0.0502% off the recorded movement.
```

- Selectors come from the page's own ids, classes and tags. The code expects the same elements and does not bring their other styles.
- A comment says how sure each animation is. Without one it is exact: the page stated the values itself. "Not exact" was measured from recorded frames. "Only approximate" means no curve fits, or the loop was longer than the recording.
- If a format cannot do an animation, the menu and the file say so and name one that can. CSS cannot follow the scroll position with a delay, for example, and GSAP applies transforms in its own fixed order.
- Text changes, clicks, slideshows on a timer and changes without a movement are not exported. Take them from the rebuild.
- CSS scroll effects use scroll timelines, which not every browser has yet.
- The code does not look at the reader's reduced-motion setting. Add that yourself.

## Design tokens

Every run also writes the design system that the page uses, into the folder `tokens`:

| File | What it is |
|---|---|
| `tokens.css` | CSS variables |
| `tokens.json` | The same with roles, number of uses, fonts and what was merged |
| `tailwind.css` | A theme for Tailwind CSS 4 |

```css
--paper: #faf6ee; /* background */
--color-text: #2a211b; /* text */
--crust: #a14d17; /* accent */
```

The report shows them as a sheet.

- Values are read from the computed styles of everything visible at the three screen sizes, and weighted by area and number of uses. A value in a stylesheet that nothing on the page uses is not a token.
- Where the page has a CSS variable for a value, the token keeps its name. A variable with another value on small screens becomes two tokens, such as `--gap` and `--gap-mobile`.
- Colours closer than 0.01 in OKLab, sizes within 1 px and durations within 20 ms are merged into the one used more, unless the page has separate variables for them. The report lists each merge.
- A role is a judgement from where a colour is used. "Accent" is a vivid colour on links and buttons or in small areas.
- States such as hover are not included, and neither are the insides of iframes. Each group holds the 32 values used most.
- Durations and easings come from the recorded motion, so `--mode mirror` has none.
- Fonts are listed with their source. **Check the licence of a font before you use it.**

## React project

```bash
node bin/twinframe.js https://your-site.example/ --react
```

`--react` also writes a Vite project into the folder `react`, made from the rebuild. Then, in that folder:

```bash
npm install
```

```bash
npm run dev
```

- **Components:** each landmark and section is a file in `src/components`, named after its id, landmark or heading. Siblings that are built the same become one component with a data array.
- **CSS:** the original stylesheets, unchanged except that a value which is exactly a design token becomes its variable.
- **Motion:** `src/motion.jsx` plays what Motion for React can. Clicks, timers, changing text, class changes and instant changes stay with the small runtime in `public/_twin`. CSS transitions and keyframes stay in the CSS.
- **Unsplit parts:** where similar elements could not become one component, the report says why.
- Forms stay switched off, password and card fields cannot be typed into, and the page still tells search engines to stay away.

The run does not build or score the project. The test suite does: on every test site it has to come within 0.5 points of the rebuild on pixels and 3 points on motion.

## Let a coding agent ask

`twinframe mcp` is an MCP server over stdio. A coding agent can copy a page with it, ask how the page moves and which design it uses, and take the code.

Add it to Claude Code, with the full path to this folder:

```bash
claude mcp add twinframe -- node /path/to/twinframe/bin/twinframe.js mcp
```

Then ask, for example: "How do the cards on https://your-site.example/ appear? Give me the GSAP code."

| Tool | What it does |
|---|---|
| `recreate_page(url, mode, fast)` | Starts a copy and returns its id at once |
| `get_job(id)` | Progress, then scores and output paths |
| `list_animations(id, trigger?)` | The animations in short form. `trigger` is `load`, `reveal`, `hover`, `loop` or `scroll`. Long lists come in parts of 100, read on with `offset` |
| `get_animation_code(id, animation, format)` | One animation as `css`, `gsap` or `motion` |
| `get_design_tokens(id)` | Colours with roles, fonts, sizes, spacing, breakpoints, durations and easings |

- A copy takes several minutes, and one runs at a time. It ends when the agent's session ends. Finished copies stay and can be asked about later by their id.
- Private and local addresses are refused. To copy a site on your own computer, add `-e TWINFRAME_BLOCK_PRIVATE=0` before the `--`.
- Results go to `twinframe-out/runs` in the folder the agent works in. Set `TWINFRAME_OUT` for one fixed place, for example the folder of the web interface. `TWINFRAME_JOB_TIMEOUT` applies as well.
- Text from the page is marked as untrusted, and the agent is told not to follow instructions in it. That lowers the risk but cannot rule it out, so look at what an agent does with a page you do not trust.

## How the scores work

The verifier loads the original and each copy the same way at 1440x900, 820x1180 and 390x844. It never sees the recording. The scroll script starts when a copy is as old as the original was, so that things on a timer are compared at the same moment. It only judges what the browser paints.

- **Pixels:** the share of equal pixels in full-page screenshots, compared with pixelmatch at threshold 0.1. A difference in page height counts as wrong pixels. pixelmatch does not count pixels it recognises as edge smoothing.
- **Motion:** the share of passed checks. While the same scroll script runs on both sides, opacity, transform, filter, clip-path, colours, position, visibility and text are read on every frame. Then the same elements are pointed at and the same buttons are pressed on both sides. The checks compare the resting state at each step, the duration and shape of each movement, the speed and range of each loop, and for things on a timer what is shown and for how long.
- **Original against itself:** a second load of the original goes through the same test. If the original matches itself only 97%, a copy at 97% is as close as can be measured.

Scores are rounded down, so 99.996 shows as 99.99.

What the motion check allows: two movements may be one screen frame apart, because sampling cannot tell those cases apart. A tail of changes below 0.3% of the range does not count towards a duration. If the page was still loading and the first frames were never painted, only the painted part is compared. The same rules apply to the original against itself.

## Repair

```bash
node bin/twinframe.js https://your-site.example/ --repair
```

With `--repair` the verifier's findings are used to improve the copy, in up to 3 rounds. It is off by default, because every attempt loads the copy again at all three sizes, which takes about a minute. Even with nothing to keep, a run can take twice as long.

- The mismatches with the largest visible area come first. The page is recorded once more per round, with 2 px scroll steps around the elements in question.
- What the new recording says differently decides the repair: a new trigger, a new curve and duration, or new start and end values. If no curve fits, the recorded frames themselves are used. A file that the copy asks for and does not have is fetched again.
- Each repair is applied alone to a second copy and measured. It stays only if the total score rises and neither a screen size nor another element gets worse by more than the noise. The noise is how far the original differs from itself, and how far two measurements of the unchanged copy differ.
- On a page that keeps changing, a repair that helped its element but failed on something else is measured a second time by the same rules.
- A round that improves nothing is the last one. At most 12 repairs are tried per round.
- The report lists every attempt with its cause, the score before and after, and why it was reverted.

Repair corrects recorded motion and missing files. It does not touch clicks, text changes, things on a timer, iframes or the mirror's own scripts.

## Safety

- Both builds block typing into password, card and one-time-code fields, and cancel form submissions. There is no option to turn this off.
- Both builds carry a content security policy that allows only their own files, and `noindex`.
- TwinFrame never tries to get past bot protection. It stops and says so.
- Every run has its own process, so a page that hangs or crashes a run cannot stop the server.
- While buttons are pressed, everything but reading is blocked: nothing is sent and no other page is opened.
- `npm audit` still names one parser package, domutils, which cheerio 1.2.0 needs in an old version. Its weaknesses are slow or crashing runs on extremely nested pages. TwinFrame refuses such pages, and the other parsers are pinned to fixed versions.

## Known limits

What no copy can do:

- **Logins, live data, random content and video ads** do not copy well, or at all. The copy shows what the page showed while it was recorded.
- **Bot protection** is respected. If a check appears while the page is copied, TwinFrame stops. If it appears during the comparison, the copy and all scores measured until then are kept, and the report says what is missing.

- **Pages that need a graphics card** may refuse a machine without one. TwinFrame then stops and says where the page went. Heavy WebGL pages that do run there are so slow that recording can end while the page is still loading. The rebuild then keeps the loading screen, and scores are low even for the original against itself.

What the rebuild does not have, and the mirror does:

- **Script behaviour that was not seen.** TwinFrame presses menus, tabs, filters, sliders and dialogs, up to 80 presses in 60 seconds, and replays what they did. Search boxes, drag and drop, keyboard shortcuts and games are not replayed. Buttons whose words suggest a real action, such as "buy", "send" or "sign in", are never pressed, and neither is anything inside a form.
- **Combinations that were not recorded.** A button leads to the state it led to during the recording.
- **Endless canvas and WebGL drawings.** They become a film of 5 seconds that repeats. They no longer react to the mouse.
- **Rounds longer than the recording.** Loops are watched for up to 20 seconds and slideshows for up to 18. Longer ones are estimated, and the report marks them as approximate.
- **Scrolling inside smaller boxes and iframes.** A box that fills most of the screen is treated like the page. Motion inside an iframe is replayed if it runs by itself.

What the comparison leaves out:

- Pages are compared up to 45,000 px of height. Motion is read on every frame for the first 1,500 elements and at rest for up to 20,000. The report says when a limit applied.
- Movements while the page loads do not count if they happen far outside the screen. Scripts are sometimes faster than the first frame and sometimes not, so even the original differs from itself there.
- Parts that a timer keeps rebuilding, such as an animated chat, are compared as a whole and not piece by piece. The replay also does not stop while such a part is off the screen.
- Up to 30 elements are pointed at and 16 are pressed twice, at most 4 per identical class.
- A slideshow or a film stands at another picture in every visit. That lowers the pixel score of a correct copy, and also of the original against itself.

## Tests

```bash
npm test
```

The tests copy local sites (GSAP, plain CSS with AOS, Motion for React, one with menus, timers, a canvas and a frame, and one with a known palette and scale) and check scores, recovered durations and easings, offline use, blocked fields and private-address blocking. They run one file at a time, because motion can only be measured on a machine that is not overloaded. Exported code is played on a blank page and compared with the original frame by frame. The React projects are installed from the npm registry, built and compared as well, so the tests need a network connection. Expect about 45 minutes.
