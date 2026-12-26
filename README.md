# TwinFrame

TwinFrame copies a public web page from its URL, including its motion, and measures how close the copy is to the original.

You get a folder and a zip with two copies you can run, and a report.

| Build | What it is | Good for |
|---|---|---|
| **mirror** | The original HTML, CSS and scripts, running offline from captured files | Highest fidelity. Menus, carousels, canvas and WebGL keep working |
| **rebuild** | Clean HTML and CSS without the original scripts. Motion is replayed by one small runtime | Readable, editable code |

The rebuild stores motion as numbers. TwinFrame watches an animation run, then writes back what it was, for example "700 ms, power2.out, 120 ms stagger".

**Copy only sites you own or have permission to copy.** Text, images, fonts and code on a page usually belong to someone.

## Install

You need Node 20 or newer.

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

The interface has no login. Put your own sign-in in front of it before you let other people reach it, and set `TWINFRAME_ALLOWED_HOSTS` to its public name.

## How the scores work

The verifier loads the original and each copy the same way at 1440x900, 820x1180 and 390x844. It never sees the recording. It only judges what the browser paints.

- **Pixels:** the share of equal pixels in full-page screenshots, compared with pixelmatch at threshold 0.1. A difference in page height counts as wrong pixels. pixelmatch does not count pixels it recognises as edge smoothing.
- **Motion:** the share of passed checks. While the same scroll script runs on both sides, opacity, transform, filter, clip-path, colours and position are read on every frame. The checks compare the resting state at each step, the duration and shape of each movement, and the speed and range of each loop.
- **Original against itself:** a second load of the original goes through the same test. If the original matches itself only 97%, a copy at 97% is as close as can be measured.

Scores are rounded down, so 99.996 shows as 99.99.

What the motion check allows: two movements may be one screen frame apart, because sampling cannot tell those cases apart. A tail of changes below 0.3% of the range does not count towards a duration. If the page was still loading and the first frames were never painted, only the painted part is compared. The same rules apply to the original against itself.

## Safety

- Both builds block typing into password, card and one-time-code fields, and cancel form submissions. There is no option to turn this off.
- Both builds carry a content security policy that allows only their own files, and `noindex`.
- TwinFrame never tries to get past bot protection. It stops and says so.
- `npm audit` reports known weaknesses in the parsers that cheerio 1.2.0, the latest version, depends on. A hostile page can use them to slow down or crash a run. In the server that also stops the other runs, so keep a hosted copy behind a restart policy.

## Known limits

- Logins, live data, random content, video ads and pages behind bot protection do not copy well, or at all.
- A page can start to show a bot check during the comparison. The copy is then kept, but it has no score.
- Hover effects are replayed in the rebuild but not scored. At most 80 targets are tried, and 12 per identical class.
- An animation that a script types or swaps in over time, such as a chat demo, stops in the state it had when the page was recorded.
- The rebuild has no script behaviour: menus, carousels that move on a timer, filters and similar things only work in the mirror.
- Motion is recovered from `style`, `class`, CSS and the Web Animations API. Motion drawn on a canvas becomes a still image in the rebuild. Motion made by changing text or SVG attributes is not recovered.
- Motion inside iframes and inside scrolling containers other than the page is not recovered.
- Loops longer than the recording are estimated, and the report marks them as approximate.
- Sites that send different HTML to phones and desktops keep one version in the mirror.
- Pages taller than 15,000 px are compared up to that height. Motion is checked on up to 1,500 elements. The report says when either limit applied.

## Tests

```bash
npm test
```

The tests copy three local sites (GSAP, plain CSS with AOS, and Motion for React) and check scores, recovered durations and easings, offline use, blocked fields and private-address blocking. They run one file at a time, because motion can only be measured on a machine that is not overloaded. Expect about nine minutes.
