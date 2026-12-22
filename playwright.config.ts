import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: './e2e', workers: 1, fullyParallel: false, timeout: 45000,
  use: { baseURL: 'http://127.0.0.1:5193', viewport: { width: 1440, height: 1000 }, headless: true, trace: 'retain-on-failure', permissions: ['microphone', 'camera'], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } },
  webServer: { command: 'npm run dev', url: 'http://127.0.0.1:5193', reuseExistingServer: !process.env.CI, timeout: 30000 },
});
