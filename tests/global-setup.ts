import { execFileSync } from 'node:child_process';

// The functional suite serves the production build through our own API server,
// so building once here keeps every spec on the same artifact.
export default function globalSetup() {
  if (process.env.SKIP_BUILD === '1') return;
  execFileSync('npx', ['vite', 'build'], { stdio: 'inherit' });
}
