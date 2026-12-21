// Benchmark: staged range query vs download-everything-then-filter.
// Prints a markdown table and writes data/bench_results.json.

import fs from 'node:fs';
import path from 'node:path';
import { buildTileset, runQuery, runBaselineFullDownload, walk } from '../src/tileset.js';
import { SphereQuery, ObbQuery, PrismQuery } from '../src/query.js';
import { LocalProvider } from '../src/provider.js';

const LON0 = 103.79;
const LAT0 = 36.06;
const HALF = 1200;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function offsetToGeodetic(dx, dy) {
  return [LON0 + dx / (111320 * Math.cos((LAT0 * Math.PI) / 180)), LAT0 + dy / 110540];
}

function makeQueries(n, seed) {
  const rand = rng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const dx = (rand() * 2 - 1) * (HALF - 120);
    const dy = (rand() * 2 - 1) * (HALF - 120);
    const [lon, lat] = offsetToGeodetic(dx, dy);
    const kind = i % 3;
    if (kind === 0) {
      const r = [60, 120, 240][i % 9 % 3];
      out.push({ kind: 'sphere', query: SphereQuery.fromGeodetic(lon, lat, 20, r), r });
    } else if (kind === 1) {
      const s = 100;
      const [lonMin, latMin] = offsetToGeodetic(dx - s / 2, dy - s / 2);
      const [lonMax, latMax] = offsetToGeodetic(dx + s / 2, dy + s / 2);
      out.push({ kind: 'box', query: ObbQuery.fromGeodeticBox(lonMin, latMin, lonMax, latMax, 0, 80) });
    } else {
      const s = 150;
      const poly = [];
      for (const [ox, oy] of [[-s, -s], [s, -s], [s, s], [-s, s]]) {
        poly.push(offsetToGeodetic(dx + ox, dy + oy));
      }
      out.push({ kind: 'prism', query: new PrismQuery(poly, 0, 80) });
    }
  }
  return out;
}

function ms(t0) {
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

function quantile(arr, q) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

async function main() {
  const dataDir = process.argv[2] || path.join(process.cwd(), 'data', 'city');
  const tilesetJson = JSON.parse(fs.readFileSync(path.join(dataDir, 'tileset.json'), 'utf8'));
  const provider = new LocalProvider(dataDir);
  const { root, tileCount } = buildTileset(tilesetJson);

  let leafContents = 0;
  let datasetBytes = 0;
  walk(root, (n) => {
    if (n.uri) { leafContents += 1; datasetBytes += provider.size(n.uri); }
  });

  const N = Number(process.env.NQ || 120);
  const queries = makeQueries(N, 424242);
  const rows = [];
  const perQuery = [];

  for (const { kind, query } of queries) {
    provider.reset();
    let t0 = process.hrtime.bigint();
    const s1 = await runQuery(root, query, { provider, stage: 1 });
    const t1 = ms(t0);
    const bytes1 = provider.bytesRead;

    provider.reset();
    t0 = process.hrtime.bigint();
    const s2 = await runQuery(root, query, { provider, stage: 2 });
    const t2 = ms(t0);
    const bytes2 = provider.bytesRead;

    provider.reset();
    t0 = process.hrtime.bigint();
    const s3 = await runQuery(root, query, { provider, stage: 3 });
    const t3 = ms(t0);
    const bytes3 = provider.bytesRead;

    const truth = new Set(s3.hits.map((h) => h.uri));
    const set1 = new Set(s1.hits.map((h) => h.uri));
    const set2 = new Set(s2.hits.map((h) => h.uri));
    const rec1 = truth.size ? [...truth].filter((u) => set1.has(u)).length / truth.size : 1;
    const rec2 = truth.size ? [...truth].filter((u) => set2.has(u)).length / truth.size : 1;

    rows.push({
      kind, truth: truth.size,
      s1: { ms: t1, bytes: bytes1, hits: set1.size, visited: s1.stats.tilesVisited, pruned: s1.stats.tilesPruned },
      s2: { ms: t2, bytes: bytes2, hits: set2.size, visited: s2.stats.tilesVisited, pruned: s2.stats.tilesPruned },
      s3: { ms: t3, bytes: bytes3, hits: truth.size, visited: s3.stats.tilesVisited, pruned: s3.stats.tilesPruned },
      rec1, rec2,
    });
  }

  // Baseline on a subset: downloading the whole tileset per query.
  const baselineN = Number(process.env.NBASE || 12);
  let baseBytes = 0, baseMs = [], baseHits = 0, baseRecallMiss = 0;
  for (let i = 0; i < baselineN; i++) {
    const { query } = queries[i];
    provider.reset();
    const t0 = process.hrtime.bigint();
    const b = await runBaselineFullDownload(root, query, { provider });
    baseMs.push(ms(t0));
    baseBytes = b.stats.bytesRead;
    baseHits += b.hits.length;
    // recall of baseline vs exact staged query
    const exact = new Set((await runQuery(root, query, { provider: new LocalProvider(dataDir), stage: 3 })).hits.map((h) => h.uri));
    const got = new Set(b.hits.map((h) => h.uri));
    const missed = [...exact].filter((u) => !got.has(u)).length;
    baseRecallMiss += missed;
  }

  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const summary = {
    tiles: tileCount,
    contents: leafContents,
    datasetBytes,
    datasetMB: datasetBytes / 1e6,
    queries: queries.length,
    stage1: {
      msMean: mean(rows.map((r) => r.s1.ms)),
      msP95: quantile(rows.map((r) => r.s1.ms), 0.95),
      bytesMean: mean(rows.map((r) => r.s1.bytes)),
      hitsMean: mean(rows.map((r) => r.s1.hits)),
      visitedMean: mean(rows.map((r) => r.s1.visited)),
      recallMean: mean(rows.map((r) => r.rec1)),
    },
    stage2: {
      msMean: mean(rows.map((r) => r.s2.ms)),
      msP95: quantile(rows.map((r) => r.s2.ms), 0.95),
      bytesMean: mean(rows.map((r) => r.s2.bytes)),
      hitsMean: mean(rows.map((r) => r.s2.hits)),
      visitedMean: mean(rows.map((r) => r.s2.visited)),
      recallMean: mean(rows.map((r) => r.rec2)),
    },
    stage3: {
      msMean: mean(rows.map((r) => r.s3.ms)),
      msP95: quantile(rows.map((r) => r.s3.ms), 0.95),
      bytesMean: mean(rows.map((r) => r.s3.bytes)),
      hitsMean: mean(rows.map((r) => r.s3.hits)),
      visitedMean: mean(rows.map((r) => r.s3.visited)),
    },
    baseline: {
      samples: baselineN,
      bytesPerQuery: baseBytes,
      msMean: mean(baseMs),
      hitsMean: baseHits / baselineN,
      missedExactTiles: baseRecallMiss,
    },
    perQuery: rows,
  };

  const tag = path.basename(path.resolve(dataDir));
  const outPath = path.join(process.cwd(), 'data', `bench_${tag}.json`);
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));

  const mbps = 50 / 8; // 50 Mbit/s in MB/s
  const fmt = (x, d = 1) => x.toFixed(d);
  console.log(`tileset: ${tileCount} tiles, ${leafContents} contents, ${fmt(summary.datasetMB)} MB`);
  console.log('');
  console.log('| method | bytes/query | transfer @50Mbit/s | compute ms (mean / p95) | tiles returned | recall |');
  console.log('|---|---|---|---|---|---|');
  console.log(`| S1 tile BV only | 0 B | 0 s | ${fmt(summary.stage1.msMean)} / ${fmt(summary.stage1.msP95)} | ${fmt(summary.stage1.hitsMean)} | ${fmt(summary.stage1.recallMean, 3)} |`);
  console.log(`| S2 + content AABB | ${fmt(summary.stage2.bytesMean / 1000)} KB | ${fmt(summary.stage2.bytesMean / 1e6 / mbps, 2)} s | ${fmt(summary.stage2.msMean)} / ${fmt(summary.stage2.msP95)} | ${fmt(summary.stage2.hitsMean)} | ${fmt(summary.stage2.recallMean, 3)} |`);
  console.log(`| S3 + exact triangles | ${fmt(summary.stage3.bytesMean / 1e6, 2)} MB | ${fmt(summary.stage3.bytesMean / 1e6 / mbps, 2)} s | ${fmt(summary.stage3.msMean)} / ${fmt(summary.stage3.msP95)} | ${fmt(summary.stage3.hitsMean)} | exact |`);
  console.log(`| download-all baseline | ${fmt(summary.baseline.bytesPerQuery / 1e6, 2)} MB | ${fmt(summary.baseline.bytesPerQuery / 1e6 / mbps, 2)} s | ${fmt(summary.baseline.msMean)} | ${fmt(summary.baseline.hitsMean)} | ${summary.baseline.missedExactTiles} missed |`);
}

main().catch((e) => { console.error(e); process.exit(1); });
