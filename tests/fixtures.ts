import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Fixture {
  name: string;
  category: string;
  source: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, 'fixtures', 'hostile');

export function loadHostileFixtures(): Fixture[] {
  const manifest = JSON.parse(readFileSync(join(FIXTURE_DIR, 'manifest.json'), 'utf8')) as Array<{
    name: string;
    category: string;
    file: string;
  }>;
  return manifest.map((entry) => ({
    name: entry.name,
    category: entry.category,
    source: readFileSync(join(FIXTURE_DIR, entry.file), 'utf8'),
  }));
}

export function loadDemoSamples(): Fixture[] {
  const dir = join(HERE, 'fixtures', 'demo');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.svg'))
    .map((file) => ({
      name: file.replace('.svg', ''),
      category: 'demo',
      source: readFileSync(join(dir, file), 'utf8'),
    }));
}
