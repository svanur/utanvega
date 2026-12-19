import { defineConfig } from 'vitest/config';

// Minimal, frontend-scoped test config. Pure data/logic tests (e.g. frontend/data/*), as well as
// component rendering tests that only need react-dom/server's renderToStaticMarkup (e.g.
// ElevationCurveBackground.test.tsx, #1013), only need a Node environment — no DOM/jsdom
// dependency has been added.
//
// #2120: `fileParallelism: false` runs test files one at a time instead of vitest's default of
// spreading them across a worker-thread pool sized to the machine's CPU core count. Same root
// cause and fix as admin/vitest.config.ts's #1393 comment: SendTipButton.test.tsx's "detailed
// mode persists" tests (SendTipButton.test.tsx:148-167) switch to detailed mode, which triggers
// a real, unmocked html2canvas(document.body, ...) call inside jsdom (SendTipButton.tsx:45-58,
// 81-91) — CPU/DOM-heavy, and reliably under 1s alone, but with 62 files' worth of jsdom+MUI
// mounts competing for the same CPU cores at once under `npm test`, this was measured
// intermittently stretching past vitest's default 5000ms testTimeout. Capping
// `poolOptions.threads.maxThreads` was rejected for the same reason it was rejected in #1393: it
// only queues more file-runs onto fewer threads without reducing total CPU demand. This removes
// the cross-file contention entirely instead of just raising the timeout. Trade-off: full-suite
// wall-clock time increases (parallel vs. sequential), accepted since correctness matters more
// than shaving time off a local run. Mocking html2canvas in the test file itself would also
// remove the contention, and was considered, but kept out of scope here to match the #1393
// precedent of fixing this at the vitest.config.ts level rather than per-test.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/*.test.ts', '**/*.test.tsx'],
    fileParallelism: false,
    setupFiles: ['./test-setup.ts'],
  },
});
