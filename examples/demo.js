// Minimal end-to-end demonstration on the synthetic city tileset.
// Usage: node examples/demo.js [dataDir]

import fs from 'node:fs';
import path from 'node:path';
import { buildTileset, runQuery } from '../src/tileset.js';
import { SphereQuery, ObbQuery, PrismQuery } from '../src/query.js';
import { LocalProvider } from '../src/provider.js';

const dataDir = process.argv[2] || path.join(process.cwd(), 'data', 'city_loose');
const tileset = JSON.parse(fs.readFileSync(path.join(dataDir, 'tileset.json'), 'utf8'));
const { root, tileCount } = buildTileset(tileset);

const queries = [
  ['sphere r=150 m at city centre', SphereQuery.fromGeodetic(103.79, 36.06, 20, 150)],
  ['box 100 x 100 m', ObbQuery.fromGeodeticBox(103.789, 36.059, 103.790, 36.060, 0, 80)],
  ['prism 300 x 300 m', new PrismQuery(
    [[103.788, 36.059], [103.791, 36.059], [103.791, 36.061], [103.788, 36.061]], 0, 80)],
];

console.log(`tileset: ${tileCount} tiles`);
for (const [name, q] of queries) {
  const provider = new LocalProvider(dataDir);
  const parts = [];
  for (const stage of [1, 2, 3]) {
    provider.reset();
    const r = await runQuery(root, q, { provider, stage });
    parts.push(`S${stage}: ${r.hits.length} tiles, ${provider.bytesRead} B`);
  }
  console.log(`${name}\n  ${parts.join(' | ')}`);
}
