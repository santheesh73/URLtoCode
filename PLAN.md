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
