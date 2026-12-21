// Tileset tree, transform composition, and the staged range query.

import {
  obbFromTilesetBox, aabbFromTilesetRegion, obbFromAabb, obbCorners,
  aabbFromPoints, aabbUnion,
} from './bounds.js';
import { mat4Identity, mat4Multiply, mat4TransformPoint, normalize, len, sub, dot } from './math.js';
import { parseContentHeader, contentAabb, contentTriangles, NeedsMoreBytes } from './gltf.js';

function transformObb(obb, m) {
  const center = mat4TransformPoint(m, obb.center);
  const axes = [];
  const half = [];
  for (let i = 0; i < 3; i++) {
    const a = obb.axes[i];
    const v = [
      m[0] * a[0] + m[4] * a[1] + m[8] * a[2],
      m[1] * a[0] + m[5] * a[1] + m[9] * a[2],
      m[2] * a[0] + m[6] * a[1] + m[10] * a[2],
    ];
    const s = len(v);
    axes.push(normalize(v));
    half.push(obb.half[i] * (s || 1));
  }
  return { center, axes, half };
}

export function buildTileset(json, opts = {}) {
  const rootWorld = mat4Identity();
  let tileCount = 0;

  const make = (t, parentWorld, parent) => {
    const world = t.transform ? mat4Multiply(parentWorld, t.transform) : parentWorld;
    const bv = t.boundingVolume || {};
    let obb;
    if (bv.box) obb = transformObb(obbFromTilesetBox(bv.box), world);
    else if (bv.region) obb = obbFromAabb(aabbFromTilesetRegion(bv.region));
    else if (bv.sphere) {
      const c = mat4TransformPoint(world, bv.sphere.slice(0, 3));
      const s = Math.max(len([world[0], world[1], world[2]]), len([world[4], world[5], world[6]]));
      obb = { center: c, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], half: [bv.sphere[3] * s, bv.sphere[3] * s, bv.sphere[3] * s] };
    } else {
      throw new Error('tile without boundingVolume');
    }
    tileCount += 1;
    const node = {
      json: t,
      uri: t.content ? (t.content.uri || t.content.url) : null,
      geometricError: t.geometricError,
      obb,
      world,
      parent,
      children: [],
      level: parent ? parent.level + 1 : 0,
    };
    node.children = (t.children || []).map((c) => make(c, world, node));
    return node;
  };

  const root = make(json.root, rootWorld, null);
  return { root, tileCount, asset: json.asset };
}

export function walk(node, fn) {
  fn(node);
  for (const c of node.children) walk(c, fn);
}

async function readHeader(provider, uri) {
  let want = 8192;
  for (let attempt = 0; attempt < 8; attempt++) {
    const buf = await provider.read(uri, 0, want);
    try {
      const header = parseContentHeader(buf);
      return { buf, header, bytes: buf.length };
    } catch (e) {
      if (e instanceof NeedsMoreBytes) {
        want = Math.max(want * 2, e.needed);
        continue;
      }
      throw e;
    }
  }
  throw new Error(`could not read header of ${uri}`);
}

// stage 1: tile bounding volumes only (the recipe Cesium recommends on its forum)
// stage 2: + content bounding boxes harvested from glTF accessor min/max
// stage 3: + exact triangle tests
export async function runQuery(root, query, opts = {}) {
  const { provider, stage = 2 } = opts;
  const stats = {
    tilesVisited: 0,
    tilesPruned: 0,
    candidates: 0,
    headersRead: 0,
    bytesRead: 0,
    contentsDecoded: 0,
    trianglesTested: 0,
    hits: 0,
  };
  const hits = [];

  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    stats.tilesVisited += 1;
    if (!query.testObb(node.obb)) {
      stats.tilesPruned += 1;
      continue;
    }
    let isCandidate = true;

    if (stage >= 2 && node.uri) {
      const { buf, header } = await readHeader(provider, node.uri);
      stats.headersRead += 1;
      stats.bytesRead += buf.length;
      const local = contentAabb(buf, header.rtcCenter || [0, 0, 0]);
      if (local) {
        const pts = [];
        for (let k = 0; k < 8; k++) {
          const p = [
            k & 1 ? local.max[0] : local.min[0],
            k & 2 ? local.max[1] : local.min[1],
            k & 4 ? local.max[2] : local.min[2],
          ];
          pts.push(mat4TransformPoint(node.world, p));
        }
        const contentBox = obbFromAabb(aabbFromPoints(pts));
        if (!query.testObb(contentBox)) isCandidate = false;
        node.contentObb = contentBox;
      }
      if (isCandidate && stage >= 3) {
        const full = await provider.read(node.uri, 0, null);
        stats.bytesRead += full.length;
        const { positions, indices } = contentTriangles(full, header.rtcCenter || [0, 0, 0]);
        stats.contentsDecoded += 1;
        let triHit = false;
        for (let i = 0; i < indices.length; i += 3) {
          const p = (j) => {
            const o = indices[i + j] * 3;
            const v = [positions[o], positions[o + 1], positions[o + 2]];
            return mat4TransformPoint(node.world, v);
          };
          stats.trianglesTested += 1;
          if (query.testTriangle(p(0), p(1), p(2))) { triHit = true; break; }
        }
        isCandidate = triHit;
      }
    }

    if (isCandidate) {
      stats.candidates += 1;
      if (node.uri) {
        stats.hits += 1;
        hits.push({ uri: node.uri, level: node.level, geometricError: node.geometricError });
      }
    }
    for (const c of node.children) stack.push(c);
  }

  return { hits, stats };
}

// Download-the-whole-tileset baseline: fetch every content payload, then filter
// by content bounding box. This is what "just put it in PostGIS" amounts to.
export async function runBaselineFullDownload(root, query, opts = {}) {
  const { provider } = opts;
  const stats = { contentsRead: 0, bytesRead: 0, hits: 0, trianglesTested: 0 };
  const hits = [];
  const nodes = [];
  walk(root, (n) => { if (n.uri) nodes.push(n); });
  for (const node of nodes) {
    const full = await provider.read(node.uri, 0, null);
    stats.contentsRead += 1;
    stats.bytesRead += full.length;
    const { positions, indices } = contentTriangles(full);
    let hit = false;
    for (let i = 0; i < indices.length; i += 3) {
      const p = (j) => {
        const o = indices[i + j] * 3;
        const v = [positions[o], positions[o + 1], positions[o + 2]];
        return mat4TransformPoint(node.world, v);
      };
      stats.trianglesTested += 1;
      if (query.testTriangle(p(0), p(1), p(2))) { hit = true; break; }
    }
    if (hit) { stats.hits += 1; hits.push({ uri: node.uri, level: node.level }); }
  }
  return { hits, stats };
}
