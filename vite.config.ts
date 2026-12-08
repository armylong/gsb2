import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Three HTML entries: home, detail (its own frame), and the benchmark page. Home never
  // pays for the detail graph (checked by scripts/check-bundles.mjs after every build).
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: 'index.html',
        detail: 'detail.html',
        bench: 'bench/bench.html',
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
