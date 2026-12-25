import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Svi testovi dele jedan klaster; svaki pravi sopstvene organizacije (nema čišćenja: žurnal je append-only).
    fileParallelism: true,
  },
});
