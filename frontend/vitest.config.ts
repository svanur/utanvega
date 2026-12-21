import { defineConfig } from 'vitest/config';

// Minimal, frontend-scoped test config. Pure data/logic tests (e.g. frontend/data/*), as well as
// component rendering tests that only need react-dom/server's renderToStaticMarkup (e.g.
// ElevationCurveBackground.test.tsx, #1013), only need a Node environment — no DOM/jsdom
// dependency has been added.
//
// #2142: `fileParallelism: false` runs test files one at a time instead of vitest's default of
// spreading them across a worker-thread pool sized to the machine's CPU core count. This flag
// was added once before for #2120 (SendTipButton.test.tsx's unmocked html2canvas() call timing
// out under contention) and reverted for #2123 after that one call was mocked — but #2123's fix
// only removed *that* file's own CPU cost, not the underlying contention between files, which
// #2142's investigation re-confirmed still exists: under synthetic CPU load (background
// processes saturating 2-3x this machine's core count), repeated full-suite runs intermittently
// timed out a *different* test file each time — AdventCalendarPage.test.tsx's "share for a bonus
// ticket" test (#2142) in one run, PaceCalculator.test.tsx/RacesPage.sortSync.test.tsx/
// SendTipButton.test.tsx in others, all at the exact default 5000ms testTimeout, with zero
// relation between the failing files' logic (fake timers, drag-driven recompute, URL sync,
// screenshot capture) — the signature of CPU contention between concurrently-running files, not
// a bug in any one test. The suite passed 3/3 clean full-suite runs with no synthetic load, so
// this is purely a worker-thread scheduling problem, same root cause and fix as
// admin/vitest.config.ts's #1393 comment and #2120's original fix. Capping
// `poolOptions.threads.maxThreads` was rejected for the same reason it was in #1393/#2120: it
// only queues more file-runs onto fewer threads without reducing total CPU demand. Trade-off:
// full-suite wall-clock time roughly doubles (parallel vs. sequential) — accepted since
// correctness matters more than shaving time off a local/CI run, matching the #1393 precedent
// that has stood on the admin config ever since.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/*.test.ts', '**/*.test.tsx'],
    fileParallelism: false,
    setupFiles: ['./test-setup.ts'],
  },
});
