/**
 * Browser tests, against the built app.
 *
 * Why the build and not `npm run dev`: the dev server on 5173 is AK's (see
 * CLAUDE.md), and `dist` is what would actually be hosted — the worker URL, the
 * WASM asset paths and the chunk splitting are all build-time decisions that a
 * dev-server test would never exercise. `import.meta.env.DEV` is false here, so
 * the AI bar is inert, which is correct: these tests must not spend money.
 *
 * Everything here is one browser, one worker, serially. Three tabs each pulling
 * a 23 MB OpenCascade build is not a faster test run.
 */
import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;

export default defineConfig({
  testDir: "./tests/browser",
  /*
   * Only `.spec.ts`. Playwright's default pattern also takes `.test.ts`, which
   * would collect `pixels.test.ts` — Vitest's test for the decoder living in
   * the same folder as the specs that use it. The split is by suffix, and both
   * runners are told about it explicitly: Vitest's `include` in vite.config.ts
   * is the other half.
   */
  testMatch: "**/*.spec.ts",
  /*
   * Two minutes a test. These are not slow by accident: every one of them waits
   * for a real geometry kernel to load and build a real solid, and the kernel
   * alone is allowed sixty seconds by the app itself. A timeout under that
   * would fail before the app's own error path had a chance to speak.
   */
  timeout: 120_000,
  expect: { timeout: 30_000 },

  // One at a time. They share a port and a browser profile, and the point of
  // these tests is fidelity rather than throughput.
  workers: 1,
  fullyParallel: false,

  // A flaky browser test that is retried into passing is worse than no test,
  // so locally: none. CI retries once, because a shared runner really does
  // stall occasionally, and a report marked "flaky" says so out loud.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,

  reporter: process.env.CI ? [["html", { open: "never" }], ["list"]] : [["list"]],

  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The trace is the whole value of a CI failure: without it a red tick says
    // "expected visible, got hidden" and there is no page left to look at.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],

  webServer: {
    // `npm run build` has already run by the time this starts — `test:browser`
    // does it — so this only serves what is in dist.
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    // Never silently adopt a server that is already there: it would be serving
    // someone else's build, which is exactly the "stale server" trap D-note on
    // strictPort exists to avoid.
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
