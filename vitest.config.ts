import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.js'],
    // Run in a browser, see vitest.browser.config.ts
    exclude: [...configDefaults.exclude, 'test/browser/**'],
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      include: ['lib/**/*.js'],
      reporter: ['lcov', 'text']
    }
  }
});
