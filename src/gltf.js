// Structural parsing of glTF-Binary (glb) and Batched 3D Model (b3dm) payloads.
// Only the header (JSON chunk) is needed for Stage B; the BIN chunk is decoded
// lazily for the exact Stage C test.

import {
  mat4Identity, mat4Multiply, mat4FromTRS, mat4TransformPoint,
} from './math.js';
import { aabbFromPoints, aabbUnion } from './bounds.js';

const GLB_MAGIC = 0x46546c67;
const B3DM_MAGIC = 0x6d643362;
const JSON_CHUNK = 0x4e4f534a;

const COMPONENT_SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export class NeedsMoreBytes extends Error {
  constructor(needed) {
    super(`need at least ${needed} bytes`);
    this.needed = needed;
  }
}

// Returns { json, binOffset, glbOffset, rtcCenter, headerBytes }.
export function parseContentHeader(buf) {
  if (buf.length < 4) throw new NeedsMoreBytes(12);
  const magic = buf.readUInt32LE(0);
  if (magic === GLB_MAGIC) return parseGlb(buf, 0);
  if (magic === B3DM_MAGIC) {
    if (buf.length < 28) throw new NeedsMoreBytes(28);
    const ftJsonLen = buf.readUInt32LE(12);
    const ftBinLen = buf.readUInt32LE(16);
    const btJsonLen = buf.readUInt32LE(20);
    const btBinLen = buf.readUInt32LE(24);
    const glbOffset = 28 + ftJsonLen + ftBinLen + btJsonLen + btBinLen;
    if (buf.length < glbOffset + 20) throw new NeedsMoreBytes(glbOffset + 20);
    let rtcCenter = null;
    if (ftJsonLen > 0) {
      const ft = JSON.parse(buf.toString('utf8', 28, 28 + ftJsonLen).trim() || '{}');
      if (ft.RTC_CENTER) rtcCenter = ft.RTC_CENTER;
    }
    const inner = parseGlb(buf, glbOffset);
    return { ...inner, glbOffset, rtcCenter, headerBytes: inner.glbOffset + inner.headerBytes - glbOffset };
  }
  throw new Error(`unsupported content magic 0x${magic.toString(16)}`);
}

function parseGlb(buf, base) {
  if (buf.length < base + 20) throw new NeedsMoreBytes(base + 20);
  const chunkLen = buf.readUInt32LE(base + 12);
  const chunkType = buf.readUInt32LE(base + 16);
  if (chunkType !== JSON_CHUNK) throw new Error('first glTF chunk is not JSON');
  const jsonStart = base + 20;
  const jsonEnd = jsonStart + chunkLen;
  if (buf.length < jsonEnd) throw new NeedsMoreBytes(jsonEnd);
  const json = JSON.parse(buf.toString('utf8', jsonStart, jsonEnd).trim());
  let binOffset = null;
  if (buf.length >= jsonEnd + 8) {
    const binLen = buf.readUInt32LE(jsonEnd);
    binOffset = jsonEnd + 8;
  }
  return { json, binOffset, glbOffset: base, headerBytes: jsonEnd - base };
}

function nodeWorldMatrices(gltf) {
  const out = new Array(gltf.nodes ? gltf.nodes.length : 0).fill(null);
  const visit = (idx, parent) => {
    const node = gltf.nodes[idx];
    const local = node.matrix
      ? node.matrix.slice()
      : mat4FromTRS(node.translation, node.rotation, node.scale);
    const world = mat4Multiply(parent, local);
    out[idx] = world;
    for (const c of node.children || []) visit(c, world);
  };
  const roots = gltf.scenes && gltf.scenes[gltf.scene || 0]
    ? gltf.scenes[gltf.scene || 0].nodes || []
    : (gltf.nodes || []).map((_, i) => i);
  for (const r of roots) visit(r, mat4Identity());
  return out;
}

// Conservative AABB of all POSITION accessors, in the tile frame.
export function contentAabb(buf, offsetFix = [0, 0, 0]) {
  const { json } = parseContentHeader(buf);
  const worlds = nodeWorldMatrices(json);
  let box = null;
  (json.nodes || []).forEach((node, i) => {
    if (node.mesh === undefined) return;
    const mesh = json.meshes[node.mesh];
    const world = worlds[i] || mat4Identity();
    for (const prim of mesh.primitives || []) {
      const posIdx = prim.attributes && prim.attributes.POSITION;
      if (posIdx === undefined) continue;
      const acc = json.accessors[posIdx];
      if (!acc.min || !acc.max) continue;
      const local = [];
      for (let k = 0; k < 8; k++) {
        local.push([
          k & 1 ? acc.max[0] : acc.min[0],
          k & 2 ? acc.max[1] : acc.min[1],
          k & 4 ? acc.max[2] : acc.min[2],
        ]);
      }
      const pts = local.map((p) => {
        const q = mat4TransformPoint(world, p);
        return [q[0] + offsetFix[0], q[1] + offsetFix[1], q[2] + offsetFix[2]];
      });
      const b = aabbFromPoints(pts);
      box = box ? aabbUnion(box, b) : b;
    }
  });
  return box;
}

function readAccessor(gltf, binStart, buf, idx) {
  const acc = gltf.accessors[idx];
  const bv = gltf.bufferViews[acc.bufferView];
  const compSize = COMPONENT_SIZE[acc.componentType];
  const numComp = TYPE_COUNT[acc.type];
  const stride = bv.byteStride || compSize * numComp;
  const base = binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Array(acc.count);
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride;
    const v = new Array(numComp);
    for (let c = 0; c < numComp; c++) {
      const o = off + c * compSize;
      switch (acc.componentType) {
        case 5126: v[c] = buf.readFloatLE(o); break;
        case 5125: v[c] = buf.readUInt32LE(o); break;
        case 5123: v[c] = buf.readUInt16LE(o); break;
        case 5121: v[c] = buf.readUInt8(o); break;
        case 5122: v[c] = buf.readInt16LE(o); break;
        case 5120: v[c] = buf.readInt8(o); break;
        default: throw new Error('bad componentType');
      }
    }
    out[i] = numComp === 1 ? v[0] : v;
  }
  return out;
}

// Decoded triangles in the tile frame: { positions: Float64Array, indices: Uint32Array }.
export function contentTriangles(buf, offsetFix = [0, 0, 0]) {
  const { json, binOffset } = parseContentHeader(buf);
  if (binOffset === null) throw new Error('content has no BIN chunk');
  const worlds = nodeWorldMatrices(json);
  const positions = [];
  const indices = [];
  (json.nodes || []).forEach((node, i) => {
    if (node.mesh === undefined) return;
    const mesh = json.meshes[node.mesh];
    const world = worlds[i] || mat4Identity();
    for (const prim of mesh.primitives || []) {
      const posIdx = prim.attributes && prim.attributes.POSITION;
      if (posIdx === undefined) continue;
      const pos = readAccessor(json, binOffset, buf, posIdx);
      const base = positions.length / 3;
      for (const p of pos) {
        const q = mat4TransformPoint(world, p);
        positions.push(q[0] + offsetFix[0], q[1] + offsetFix[1], q[2] + offsetFix[2]);
      }
      if (prim.indices !== undefined) {
        for (const idx of readAccessor(json, binOffset, buf, prim.indices)) indices.push(base + idx);
      } else {
        for (let k = 0; k < pos.length; k++) indices.push(base + k);
      }
    }
  });
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}
