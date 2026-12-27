# Plan

1. **Capture, store, rewriting, mirror.** Fixture sites first, then `net/browser/capture/store/rewrite/shim/guard/serve`. Prove the mirror offline with a browser that can only reach the copy.
2. **Recorder, analysis, easing.** `recorder.js` logs style, class and WAAPI changes on frame time. `motion.js` turns the log into tracks. `easing.js` is unit-tested against real GSAP curves.
3. **Rebuild and runtime.** `snapshot.js` serialises the DOM, `build.js` writes it, `runtime.js` replays the tracks.
4. **Verifier and report.** `sampler.js` reads computed styles only. It never sees the recording.
5. **CLI, then web interface.**
6. **Full run, fixes, README, Dockerfile.**

Design decisions
- Private-address blocking is a filtering proxy that every browser connection goes through, not a request hook. Playwright does not re-run route handlers for redirects, and a proxy can pin the DNS answer it checked.
- Reveals are stored as an active range (`enter`, optional `leave`), with a separate `back` animation when they reverse.
- Trigger positions are narrowed with a second, slower pass on a fresh page, since one-shot reveals cannot be bisected.

# Second plan: export, repair, MCP, tokens, React

One phase at a time. Each ends with the full test run, a comparison with BASELINE.md and a go-ahead.

1. **Motion export**
   - New: `src/model.js` (tracks to one neutral motion model, stagger, confidence, readable selectors), `src/export.js` (CSS, GSAP and Motion for React generators), `test/export.test.js`.
   - Changed: `src/pipeline.js`, `src/report.js` (writes `motion.json` and `export/`), `bin/twinframe.js` (`--export`), `src/ui/report-view.js`, `src/ui/style.css`, `src/server.js` (download), README.
2. **Self-repair**
   - New: `src/repair.js` (ranking, causes, one trial at a time), `test/repair.test.js`.
   - Changed: `src/capture.js` and `src/inject/recorder.js` (record again around one element or scroll position), `src/motion.js` (keep the recorded frames instead of a curve), `src/store.js` (remember files that are missing), `src/pipeline.js`, `src/report.js`, `src/ui/report-view.js`, `bin/twinframe.js`, README. `src/verify.js` can reuse what it saw of the original, so an attempt does not load the live page again, and lists files a copy could not deliver. What it checks and tolerates stays the same.
3. **MCP server**
   - New: `src/mcp.js`, `src/jobs.js` (starting a run, taken out of `src/server.js`), `test/mcp.test.js`. Dependency: `@modelcontextprotocol/server`, version 2 of the official SDK, pinned. Its client package is a dev dependency for the test.
   - Changed: `bin/twinframe.js` (`mcp`), `src/server.js`, README. `get_design_tokens` comes with phase 4.
4. **Design tokens**
   - New: `src/inject/styles.js` (computed styles), `src/tokens.js`, `test/tokens.test.js`, `test/fixtures/tokens/`.
   - Changed: `src/capture.js`, `src/pipeline.js`, `src/report.js`, `src/ui/report-view.js`, `src/mcp.js`, README.
5. **React export**
   - New: `src/react.js`, `test/react.test.js`. Vite and React are dependencies of the generated project only. Its test installs them from the registry.
   - Changed: `src/pipeline.js`, `src/report.js`, `bin/twinframe.js`, README.
