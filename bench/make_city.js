// Generates a synthetic city tileset: a quadtree of glb payloads whose geometry
// is a grid of building boxes. Deterministic, so every reported number is
// reproducible from the seed alone.

import fs from 'node:fs';
import path from 'node:path';
import { enuBasis, geodeticToEcef, normalize, len } from '../src/math.js';

const LON0 = 103.79;
const LAT0 = 36.06;
const WIDTH = 2400;   // metres, east
const DEPTH = 2400;   // metres, north
const MAX_H = 60;

function enuMatrix(lon, lat, h) {
  const b = enuBasis(lon, lat);
  const t = geodeticToEcef(lon, lat, h);
  return [
    b.east[0], b.east[1], b.east[2], 0,
    b.north[0], b.north[1], b.north[2], 0,
    b.up[0], b.up[1], b.up[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function boxTriangles(cx, cy, w, d, h, out) {
  const x0 = cx - w / 2, x1 = cx + w / 2;
  const y0 = cy - d / 2, y1 = cy + d / 2;
  const z0 = 0, z1 = h;
  const v = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const faces = [
    [0, 1, 2], [0, 2, 3],       // bottom
    [4, 6, 5], [4, 7, 6],       // top
    [0, 4, 5], [0, 5, 1],       // south
    [1, 5, 6], [1, 6, 2],       // east
    [2, 6, 7], [2, 7, 3],       // north
    [3, 7, 4], [3, 4, 0],       // west
  ];
  const base = out.positions.length / 3;
  for (const p of v) out.positions.push(p[0], p[1], p[2]);
  for (const f of faces) out.indices.push(base + f[0], base + f[1], base + f[2]);
}

function buildGlb(positions, indices) {
  const posArr = Float32Array.from(positions);
  const idxArr = Uint32Array.from(indices);
  const posBytes = posArr.byteLength;
  const idxOffset = Math.ceil(posBytes / 4) * 4;
  const idxBytes = idxArr.byteLength;
  const binLength = idxOffset + idxBytes;

  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < posArr.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (posArr[i + k] < min[k]) min[k] = posArr[i + k];
      if (posArr[i + k] > max[k]) max[k] = posArr[i + k];
    }
  }

  const gltf = {
    asset: { version: '2.0', generator: 'tilequery synthetic city' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: posArr.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5125, count: idxArr.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: idxOffset, byteLength: idxBytes, target: 34963 },
    ],
    buffers: [{ byteLength: binLength }],
  };

  let json = Buffer.from(JSON.stringify(gltf), 'utf8');
  while (json.length % 4 !== 0) json = Buffer.concat([json, Buffer.from(' ')]);
  const bin = Buffer.alloc(binLength);
  Buffer.from(posArr.buffer).copy(bin, 0);
  Buffer.from(idxArr.buffer).copy(bin, idxOffset);

  const total = 12 + 8 + json.length + 8 + bin.length;
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(total, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(json.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jsonHead, json, binHead, bin]);
}

export function makeCity({ outDir, depth = 5, seed = 20261219, boxesPerLeaf = 4, looseness = 1 } = {}) {
  const rand = rng(seed);
  fs.mkdirSync(path.join(outDir, 'tiles'), { recursive: true });

  const root = {
    boundingVolume: {
      box: [0, 0, MAX_H / 2, WIDTH / 2, 0, 0, 0, DEPTH / 2, 0, 0, 0, MAX_H / 2],
    },
    geometricError: 512,
    transform: enuMatrix(LON0, LAT0, 0),
    refine: 'REPLACE',
    children: [],
  };

  const buildLevel = (node, level, x0, y0, size) => {
    if (level === depth) {
      const step = size / boxesPerLeaf;
      const out = { positions: [], indices: [] };
      for (let i = 0; i < boxesPerLeaf; i++) {
        for (let j = 0; j < boxesPerLeaf; j++) {
          const cx = x0 + step * (i + 0.5);
          const cy = y0 + step * (j + 0.5);
          const w = step * (0.45 + rand() * 0.3);
          const d = step * (0.45 + rand() * 0.3);
          const h = 8 + rand() * 32;
          boxTriangles(cx, cy, w, d, h, out);
        }
      }
      const uri = `tiles/t_${level}_${Math.round(x0)}_${Math.round(y0)}.glb`;
      fs.writeFileSync(path.join(outDir, uri), buildGlb(out.positions, out.indices));
      node.content = { uri };
      node.boundingVolume = {
        box: [x0 + size / 2, y0 + size / 2, MAX_H / 2,
          (size / 2) * looseness, 0, 0, 0, (size / 2) * looseness, 0, 0, 0, (MAX_H / 2) * looseness],
      };
      node.geometricError = 0;
      return;
    }
    const half = size / 2;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const child = {
        boundingVolume: {
          box: [x0 + dx * half + half / 2, y0 + dy * half + half / 2, MAX_H / 2,
            (half / 2) * looseness, 0, 0, 0, (half / 2) * looseness, 0, 0, 0, (MAX_H / 2) * looseness],
        },
        geometricError: Math.max(0, (WIDTH / (2 ** (level + 1))) / 8),
        refine: 'REPLACE',
        children: [],
      };
      buildLevel(child, level + 1, x0 + dx * half, y0 + dy * half, half);
      node.children.push(child);
    }
  };

  buildLevel(root, 0, -WIDTH / 2, -DEPTH / 2, WIDTH);
  const json = { asset: { version: '1.0', generator: 'tilequery synthetic city' }, geometricError: 512, root };
  fs.writeFileSync(path.join(outDir, 'tileset.json'), JSON.stringify(json, null, 2));
  return { outDir, tilesetPath: path.join(outDir, 'tileset.json') };
}

if (process.argv[1] && process.argv[1].endsWith('make_city.js')) {
  const outDir = process.argv[2] || path.join(process.cwd(), 'data', 'city');
  const res = makeCity({ outDir, depth: Number(process.argv[3] || 5), looseness: Number(process.argv[4] || 1) });
  console.log(`wrote ${res.tilesetPath}`);
}
