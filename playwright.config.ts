import { defineConfig } from '@playwright/test'

const PORT = Number(process.env.BOARD_E2E_PORT ?? 8793)
const launchOptions = process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1, // one bridge with a single-flight guard and shared fixture controls
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
    launchOptions,
    trace: 'off',
    // The suite's pixel checks are written for the light board (the app defaults to dark).
    storageState: { cookies: [], origins: [{ origin: `http://127.0.0.1:${PORT}`, localStorage: [{ name: 'wb.theme', value: 'light' }] }] },
  },
  webServer: {
    command: `npm run build && npx tsx server/index.ts --serve-dist`,
    url: `http://127.0.0.1:${PORT}/api/status`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { BOARD_PORT: String(PORT), BOARD_PROVIDER: 'fixture', BOARD_TEST_HOOKS: '1' },
  },
})
