import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true, // each test has its own browser storage
  workers: 3,
  use: {
    baseURL: 'http://localhost:4173',
    // A made-up beeping microphone. No real voice is ever used in tests.
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
    permissions: ['microphone'],
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  },
  // The real build is tested, including its content security policy.
  // OBRA_TEST_RUNNING=1 tests what already answers on that port instead, such as the Docker image.
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort',
    port: 4173,
    reuseExistingServer: process.env.OBRA_TEST_RUNNING === '1',
  },
})
