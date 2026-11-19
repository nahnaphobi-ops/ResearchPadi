// Fails when a spinning loader comes back into the app. Loading states use
// skeletons (components/loading/Skeleton), busy buttons shimmer their label
// (ShimmerText), and AI work shows ThinkingStatus. Run by `npm run lint`.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'src');
const banned = [
  { pattern: /\banimate-spin\b/, why: 'spinning class; use a Skeleton, ShimmerText or ThinkingStatus' },
  { pattern: /\bLoader2\b/, why: 'spinner icon; keep the normal icon and use ShimmerText or animate-pulse' },
];

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(tsx?|css)$/.test(entry.name)) yield path;
  }
}

const hits = [];
for (const file of files(src)) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const { pattern, why } of banned) {
      if (pattern.test(line)) hits.push(`${relative(root, file)}:${i + 1}  ${why}`);
    }
  });
}

if (hits.length) {
  console.error(`No spinners: ${hits.length} found.\n${hits.join('\n')}`);
  process.exit(1);
}
console.log('No spinners: none found.');
