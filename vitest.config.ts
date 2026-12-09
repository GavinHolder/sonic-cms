import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname),
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['__tests__/setup.ts'],
    include: ['__tests__/**/*.test.ts'],
    // Vitest's defaults (5 s a test, 10 s a hook) are too tight for this suite on a busy machine.
    // The first test of a file pays for its dynamic import of a route and everything behind it
    // (Prisma, sharp, Next), and a few tests start a Node process or write 200 rows. Alone they
    // take 2–4 s; measured with three full runs sharing the machine, the slowest took 11.5 s.
    // 30 s is about 2.5× that worst case. A test that really hangs still fails, 25 s later than
    // before; the passing path costs nothing. (This job gates every production deploy.)
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: [
        'lib/auth.ts',
        'lib/api-middleware.ts',
        'lib/seo-preview.ts',
        'app/api/auth/**/*.ts',
        'app/api/pages/**/publish/route.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
      },
    },
  },
})
