import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base,
  outputDir: 'test-results-split',
  testMatch: 'split-api.spec.ts',
  use: { ...base.use, baseURL: 'http://127.0.0.1:5197/Persona-Interview/' },
  webServer: { command: 'npx tsx scripts/split-fixture.ts', url: 'http://127.0.0.1:5197/Persona-Interview/', reuseExistingServer: false, timeout: 30000 },
});
