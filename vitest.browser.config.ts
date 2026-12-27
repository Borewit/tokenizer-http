import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

/**
 * Tests which depend on the behaviour of a browser, such as CORS. Requires an installed Chrome.
 */
export default defineConfig({
  // Prevents a reload during the tests, when Vite finds these dependencies
  optimizeDeps: { include: ['@tokenizer/range', 'obug'] },
  test: {
    include: ['test/browser/**/*.test.js'],
    globalSetup: ['test/browser/global-setup.js'],
    testTimeout: 20000,
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({ launchOptions: { channel: 'chrome' } }),
      instances: [{ browser: 'chromium' }]
    }
  }
});
