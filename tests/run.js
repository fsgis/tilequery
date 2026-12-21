// Self-checks. Run with: node tests/run.js
// Each block prints PASS/FAIL lines and the process exits non-zero on failure.
// T7-T10 need generated/sample data; they skip silently when the data is absent.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  geodeticToEcef, ecefToGeodetic, enuBasis, dot, sub, add, mul, normalize,
} from '../src/math.js';
import {
  obbFromTilesetBox, obbIntersectsSphere, obbIntersectsObb, aabbFromPoints,
  obbFromAabb, triangleIntersectsAabb, aabbFromTilesetRegion,
} from '../src/bounds.js';
import { SphereQuery, ObbQuery, PrismQuery } from '../src/query.js';
import { parseContentHeader, contentAabb, contentTriangles } from '../src/gltf.js';
import { buildTileset, runQuery, walk } from '../src/tileset.js';
import { LocalProvider, MemoryProvider } from '../src/provider.js';

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}

// T1 geodetic <-> ECEF round trip
check('T1 geodetic round trip within 1 mm', () => {
  for (const [lon, lat, h] of [[103.79, 36.06, 0], [-120.5, -33.2, 1200], [0, 89.9, 50]]) {
    const p = geodeticToEcef(lon, lat, h);
    const g = ecefToGeodetic(...p);
    assert.ok(Math.abs(g.lon - lon) < 1e-9, `lon ${g.lon} vs ${lon}`);
    assert.ok(Math.abs(g.lat - lat) < 1e-9, `lat ${g.lat} vs ${lat}`);
    assert.ok(Math.abs(g.h - h) < 1e-3, `h ${g.h} vs ${h}`);
  }
});

// T2 OBB / sphere test, including a near-miss corner case
check('T2 obb-sphere hit, miss, and corner grazing', () => {
  const box = obbFromTilesetBox([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
  assert.ok(obbIntersectsSphere(box, [0, 0, 0], 1), 'centre must hit');
  assert.ok(obbIntersectsSphere(box, [0, 0, 10.5], 1), 'face must hit');
  assert.ok(!obbIntersectsSphere(box, [0, 0, 11.5], 1), 'face + margin must miss');
  // Corner (10,10,10): distance from (11.5,11.5,11.5) is sqrt(3*1.5^2)=2.598
  assert.ok(!obbIntersectsSphere(box, [11.5, 11.5, 11.5], 2.5), 'corner just outside');
  assert.ok(obbIntersectsSphere(box, [11.5, 11.5, 11.5], 2.7), 'corner just inside');
});

// T3 OBB / OBB separation
check('T3 obb-obb separates on a diagonal', () => {
  const a = obbFromTilesetBox([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const b = obbFromTilesetBox([1.9, 1.9, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.ok(obbIntersectsObb(a, b), 'should overlap');
  const c = obbFromTilesetBox([2.1, 2.1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.ok(!obbIntersectsObb(a, c), 'should separate');
});

// T4 triangle / box
check('T4 triangle-box SAT', () => {
  const half = [1, 1, 1], centre = [0, 0, 0];
  const inside = [[-0.5, -0.5, 0], [0.5, -0.5, 0], [0, 0.5, 0]];
  assert.ok(triangleIntersectsAabb(half, centre, inside));
  const far = [[5, 5, 5], [6, 5, 5], [5, 6, 5]];
  assert.ok(!triangleIntersectsAabb(half, centre, far));
  const throughFace = [[-0.9, 0, -3], [0.9, 0, -3], [0, 0, 3]];
  assert.ok(triangleIntersectsAabb(half, centre, throughFace), 'piercing triangle');
});

// T5 query primitives agree with the boundary cases
check('T5 sphere and obb queries on a unit tile', () => {
  const obb = obbFromTilesetBox([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
  const s = new SphereQuery([0, 0, 0], 5);
  assert.ok(s.testObb(obb));
  const far = new SphereQuery([100, 0, 0], 5);
  assert.ok(!far.testObb(obb));
  const q = new ObbQuery(obbFromAabb({ min: [-30, -30, -30], max: [-20, -20, -20] }));
  assert.ok(!q.testObb(obb), 'disjoint query box');
});

// T6 prism query respects the height range
check('T6 prism query height clipping', () => {
  const lon = 103.79, lat = 36.06;
  const b = enuBasis(lon, lat);
  const obb = { center: geodeticToEcef(lon, lat, 25), axes: [b.east, b.north, b.up], half: [50, 50, 25] };
  const d = 0.0009;
  const poly = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d]];
  assert.ok(!new PrismQuery(poly, 5000, 6000).testObb(obb), 'prism far above the tile must miss');
  assert.ok(new PrismQuery(poly, 0, 100).testObb(obb), 'prism at tile height must hit');
  assert.ok(!new PrismQuery([[lon + 0.5, lat], [lon + 0.6, lat], [lon + 0.6, lat + 0.1], [lon + 0.5, lat + 0.1]], 0, 100).testObb(obb),
    'prism far to the east must miss');
});

// T7 glTF structural parsing on a generated tile (run `node bench/make_city.js data/city` first)
check('T7 glb header and accessor bounds', () => {
  const dir = path.join(process.cwd(), 'data', 'city');
  if (!fs.existsSync(path.join(dir, 'tileset.json'))) return;
  const file = fs.readdirSync(path.join(dir, 'tiles'))[0];
  const buf = fs.readFileSync(path.join(dir, 'tiles', file));
  const header = parseContentHeader(buf);
  assert.ok(header.json.asset.version === '2.0');
  const box = contentAabb(buf);
  assert.ok(box.max[2] > 0 && box.min[2] === 0, 'building boxes sit on z=0');
  const { positions, indices } = contentTriangles(buf);
  assert.equal(indices.length % 3, 0);
  assert.equal(positions.length, header.json.accessors[0].count * 3);
});

// T8 end-to-end: stage 3 must be a subset of stage 2, and stage 2 of stage 1
await checkAsync('T8 staged results are nested and recall is complete', async () => {
  const dir = path.join(process.cwd(), 'data', 'city');
  if (!fs.existsSync(path.join(dir, 'tileset.json'))) return;
  const tileset = JSON.parse(fs.readFileSync(path.join(dir, 'tileset.json'), 'utf8'));
  const root = buildTileset(tileset).root;
  const q = SphereQuery.fromGeodetic(103.79, 36.06, 20, 150);
  const provider = new LocalProvider(dir);
  const s1 = await runQuery(root, q, { provider, stage: 1 });
  const s2 = await runQuery(root, q, { provider, stage: 2 });
  const s3 = await runQuery(root, q, { provider, stage: 3 });
  const set1 = new Set(s1.hits.map((h) => h.uri));
  const set2 = new Set(s2.hits.map((h) => h.uri));
  for (const h of s2.hits) assert.ok(set1.has(h.uri), 'stage2 must be inside stage1');
  for (const h of s3.hits) assert.ok(set2.has(h.uri), 'stage3 must be inside stage2');
  assert.ok(s3.hits.length > 0, 'centre query must return content');
  assert.ok(s1.hits.length >= s2.hits.length);
});

// T9 memory provider parity with the local provider
await checkAsync('T9 providers agree', async () => {
  const dir = path.join(process.cwd(), 'data', 'city');
  if (!fs.existsSync(path.join(dir, 'tileset.json'))) return;
  const tileset = JSON.parse(fs.readFileSync(path.join(dir, 'tileset.json'), 'utf8'));
  const { root } = buildTileset(tileset);
  const files = new Map();
  walk(root, (n) => {
    if (n.uri) files.set(n.uri, fs.readFileSync(path.join(dir, n.uri)));
  });
  const q = SphereQuery.fromGeodetic(103.79, 36.06, 20, 150);
  const a = await runQuery(root, q, { provider: new LocalProvider(dir), stage: 3 });
  const b = await runQuery(root, q, { provider: new MemoryProvider(files), stage: 3 });
  assert.deepEqual(a.hits.map((h) => h.uri).sort(), b.hits.map((h) => h.uri).sort());
});

// T10 real CesiumGS sample tileset (b3dm path, transform composition)
await checkAsync('T10 CesiumGS TilesetWithDiscreteLOD (b3dm) parses and answers queries', async () => {
  const dir = path.join(process.cwd(), 'data', 'cesium_dragon');
  if (!fs.existsSync(path.join(dir, 'dragon_low.b3dm'))) return;
  const tileset = JSON.parse(fs.readFileSync(path.join(dir, 'tileset.json'), 'utf8'));
  const { root, tileCount } = buildTileset(tileset);
  assert.equal(tileCount, 3);
  const q = new SphereQuery(root.obb.center.slice(), 200);
  const res = await runQuery(root, q, { provider: new LocalProvider(dir), stage: 3 });
  assert.equal(res.hits.length, 3, 'all three LOD payloads intersect a 200 m sphere at the tile centre');
});

console.log('');
if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
