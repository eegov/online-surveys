import { defineConfig } from '@playwright/test';
import { join } from 'node:path';

const { E2E_RUN: run, E2E_URL: baseURL } = process.env;
if (!run || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) {
  throw Error('Запустите npm run e2e или npm run e2e:demo из корня проекта');
}
const demo = process.env.E2E_DEMO === '1';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.mjs',
  outputDir: join(run, 'artifacts'),
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: join(run, 'report'), open: 'never' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    headless: !demo,
    launchOptions: { slowMo: demo ? 400 : 0 },
  },
});
