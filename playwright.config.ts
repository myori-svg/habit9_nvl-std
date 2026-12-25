// e2e 설정. 앱은 로컬이든 배포든 운영 Firestore를 쓴다 — e2e/README.md 참고.
import { defineConfig, devices } from '@playwright/test';
import { BASE_URL } from './e2e/support/env.ts';

// 이번 실행이 만든 소설만 정리하기 위한 표시(워커에도 그대로 전달된다).
process.env.E2E_RUN_ID ??= `${Date.now()}-${process.pid}`;

const base = new URL(BASE_URL);
const isLocal = ['localhost', '127.0.0.1'].includes(base.hostname);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  // AI 비용과 중복 쓰기를 피하려고 자동 재시도를 하지 않는다.
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: BASE_URL,
    actionTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: isLocal
    ? {
        command: `npm run dev -- --port ${base.port || 3000}`,
        url: BASE_URL,
        reuseExistingServer: true,
        timeout: 180_000,
      }
    : undefined,
});
