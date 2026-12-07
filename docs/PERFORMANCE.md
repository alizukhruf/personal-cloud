# Performance

Personal Cloud is used from a desktop window, a browser on the LAN and a phone over the
tailnet, so both *how fast it loads* and *how smooth it scrolls* matter. This file records
what the front end does about that, so a future change does not quietly undo it.

## Load size

- **`web/dist` is pre-compressed at build time.** `npm run build` runs
  `scripts/precompress.mjs` (npm's `postbuild`), which writes a `.br` and a `.gz` twin next
  to every text asset. `server/lib/precompressed.js` then answers with the twin the browser
  says it accepts. A full build drops from ~808 kB to ~180 kB over the wire (78% smaller);
  the main JavaScript chunk alone goes from 328 kB to 90 kB.
- **Pages are separate chunks.** `web/src/App.jsx` loads every page with `React.lazy`, so the
  shell, sidebar and login screen no longer wait for the note editor, the locker or the
  settings page. `AppShell` holds the `Suspense` boundary, which keeps the shell on screen
  while a page chunk arrives (`web/src/theme.css` → `.page-loading`).
- **Assets are cached hard.** Hashed files under `/assets` are immutable for a year; the HTML
  document is `no-cache`, so a new build is picked up on the next load.

Nothing needs to be configured: a normal `npm run build` (and therefore `npm run desktop`,
`npm run dist`) produces compressed output. Run `npm run precompress` alone to refresh the
twins without a rebuild.

## Paint budget (scrolling and movement)

`web/src/perf.css` is imported *after* `theme.css` and removes the effects that used to cost a
full-frame repaint. The look is unchanged, the per-frame work is not:

- `backdrop-filter` is disabled everywhere. There were 78 of them, including one on every file
  card, and each one re-blurs the whole surface behind it on every scroll frame.
- The three ambient orbs keep their gradient but lose `filter: blur(...)` (100-140 px on a
  680 px circle); the gradient already fades to transparent, which is what the blur faked.
- The decorative glow animations (breathing/sweeping/pulsing pseudo-elements) are frozen.
  Spinners, skeletons and the typewriter caret still animate.
- File cards and rows no longer replay an entrance animation with a per-item delay, so
  opening a 200 item folder no longer starts 200 animations at once.
- Panel tints became (nearly) solid, because the blur that used to hide the wallpaper is gone.

## Counters and lists

`AnimatedNumber` count-ups are budgeted: at most six run at the same time
(`MAX_ANIMATED`), and any extra one shows its final value immediately. File metadata
(`web/src/components/FileGrid.jsx`) is formatted, never counted up - the dashboard still
animates its totals, which is where the animation is actually visible.

## Rules of thumb for new UI

1. Do not add `backdrop-filter`, `filter: blur()` on large elements, or infinite animations on
   anything that sits under a scrolling surface.
2. Prefer `opacity` and `transform` for motion; they are the two properties the compositor can
   animate without re-painting.
3. Keep per-item work out of list rows: no timers, no `requestAnimationFrame`, no layout reads.
4. Remember that the server ships `web/dist`, so a change to the front end only reaches the
   phone after a rebuild and reinstall of the desktop app.
