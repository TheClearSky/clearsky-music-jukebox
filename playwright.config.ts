import { defineConfig } from '@playwright/test';

/**
 * Two-browser tests of Listen together (e2e/*.e2e.ts), on this machine only: the app from Vite's dev server, and a
 * Nostr relay of its own (e2e/relay.mjs) instead of the public ones, so they need no internet and no real music (the
 * songs are tones made by the tests). CI runs them on every pull request (.github/workflows/e2e.yml).
 *
 *   npm run test:e2e                      (Playwright's Chromium; locally E2E_CHANNEL=chrome uses the installed Chrome)
 */
const PORT = Number(process.env.E2E_PORT ?? 5199);
const RELAY = Number(process.env.E2E_RELAY_PORT ?? 7777);

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  outputDir: 'e2e/.out/results',
  timeout: 150_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'e2e/.out/report' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/clearsky-music-jukebox/`,
    ...(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL } : {}),
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      // (The microphone is the browser's made-up one, and it is given without a question, as a headless browser cannot ask:
      // no test ever opens a real one. A refusal is made up in voice.e2e.ts. No sound out; media plays without a tap; WebRTC
      // offers the plain local address, which the two browsers on one machine need without mDNS.)
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    },
  },
  webServer: [
    { command: `node e2e/relay.mjs ${RELAY}`, port: RELAY, reuseExistingServer: false, timeout: 20_000 },
    {
      command: `node node_modules/vite/bin/vite.js --port ${PORT} --strictPort --host 127.0.0.1`,
      url: `http://127.0.0.1:${PORT}/clearsky-music-jukebox/`,
      env: { VITE_E2E_RELAYS: `ws://127.0.0.1:${RELAY}` },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
