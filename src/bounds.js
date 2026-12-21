// Bounding volumes and intersection tests.
// An OBB is {center:[3], axes:[[3],[3],[3]], half:[3]} with axes orthonormal.
// An AABB is {min:[3], max:[3]}.

import {
  add, sub, mul, dot, cross, normalize, len,
  geodeticToEcef, ecefToGeodetic,
} from './math.js';

export function aabbFromPoints(points) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
  }
  return { min, max };
}

export function aabbUnion(a, b) {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

export function aabbCenter(a) {
  return [(a.min[0] + a.max[0]) / 2, (a.min[1] + a.max[1]) / 2, (a.min[2] + a.max[2]) / 2];
}

export function aabbHalf(a) {
  return [(a.max[0] - a.min[0]) / 2, (a.max[1] - a.min[1]) / 2, (a.max[2] - a.min[2]) / 2];
}

export function aabbCorners(a) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    out.push([
      i & 1 ? a.max[0] : a.min[0],
      i & 2 ? a.max[1] : a.min[1],
      i & 4 ? a.max[2] : a.min[2],
    ]);
  }
  return out;
}

export function obbFromAabb(a) {
  return {
    center: aabbCenter(a),
    axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    half: aabbHalf(a),
  };
}

export function obbCorners(o) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1, sz = i & 4 ? 1 : -1;
    out.push(add(o.center, add(
      add(mul(o.axes[0], sx * o.half[0]), mul(o.axes[1], sy * o.half[1])),
      mul(o.axes[2], sz * o.half[2]),
    )));
  }
  return out;
}

export function aabbOfObb(o) {
  return aabbFromPoints(obbCorners(o));
}

// 3D Tiles "box": [cx,cy,cz, hx0,hy0,hz0, hx1,hy1,hz1, hx2,hy2,hz2] in the tile frame.
// halfAxes are vectors of full half-length, so axis = normalize(col), half = |col|.
export function obbFromTilesetBox(b) {
  const center = [b[0], b[1], b[2]];
  const cols = [
    [b[3], b[4], b[5]],
    [b[6], b[7], b[8]],
    [b[9], b[10], b[11]],
  ];
  const axes = cols.map((c) => normalize(c));
  const half = cols.map((c) => len(c));
  return { center, axes, half };
}

// 3D Tiles "region": [west, south, east, north, minHeight, maxHeight] in radians / metres.
// Converted to a conservative ECEF AABB by sampling the boundary.
export function aabbFromTilesetRegion(r) {
  const [w, s, e, n, hmin, hmax] = r;
  const toDeg = (x) => (x * 180) / Math.PI;
  const pts = [];
  const nl = 8;
  for (let i = 0; i <= nl; i++) {
    const lon = w + ((e - w) * i) / nl;
    const lat = s + ((n - s) * i) / nl;
    for (const lonEdge of [w, e]) {
      for (const h of [hmin, hmax]) pts.push(geodeticToEcef(toDeg(lonEdge), toDeg(lat), h));
    }
    for (const latEdge of [s, n]) {
      for (const h of [hmin, hmax]) pts.push(geodeticToEcef(toDeg(lon), toDeg(latEdge), h));
    }
  }
  return aabbFromPoints(pts);
}

// Distance from a point to an OBB surface (0 if inside).
export function obbPointDistance(o, p) {
  const d = sub(p, o.center);
  let acc = 0;
  for (let i = 0; i < 3; i++) {
    const proj = dot(d, o.axes[i]);
    const excess = Math.abs(proj) - o.half[i];
    if (excess > 0) acc += excess * excess;
  }
  return Math.sqrt(acc);
}

export function obbIntersectsSphere(o, center, radius) {
  // Squared formulation: sum of squared positive excesses <= r^2.
  const d = sub(center, o.center);
  let acc = 0;
  for (let i = 0; i < 3; i++) {
    const proj = dot(d, o.axes[i]);
    const excess = Math.abs(proj) - o.half[i];
    if (excess > 0) acc += excess * excess;
  }
  return acc <= radius * radius;
}

export function obbIntersectsObb(a, b, eps = 1e-9) {
  // Separating axis theorem on 15 axes.
  const d = sub(b.center, a.center);
  const R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const AbsR = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      R[i][j] = dot(a.axes[i], b.axes[j]);
      AbsR[i][j] = Math.abs(R[i][j]) + eps;
    }
  }
  const t = [dot(d, a.axes[0]), dot(d, a.axes[1]), dot(d, a.axes[2])];
  const ah = a.half, bh = b.half;

  for (let i = 0; i < 3; i++) {
    if (Math.abs(t[i]) > ah[i] + bh[0] * AbsR[i][0] + bh[1] * AbsR[i][1] + bh[2] * AbsR[i][2]) return false;
  }
  for (let j = 0; j < 3; j++) {
    const v = Math.abs(t[0] * R[0][j] + t[1] * R[1][j] + t[2] * R[2][j]);
    if (v > ah[0] * AbsR[0][j] + ah[1] * AbsR[1][j] + ah[2] * AbsR[2][j] + bh[j]) return false;
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const i1 = (i + 1) % 3, i2 = (i + 2) % 3;
      const j1 = (j + 1) % 3, j2 = (j + 2) % 3;
      const ra = ah[i1] * AbsR[i2][j] + ah[i2] * AbsR[i1][j];
      const rb = bh[j1] * AbsR[i][j2] + bh[j2] * AbsR[i][j1];
      const tv = Math.abs(t[i2] * R[i1][j] - t[i1] * R[i2][j]);
      if (tv > ra + rb) return false;
    }
  }
  return true;
}

// Triangle vs axis-aligned box, Akenine-Moller separating-axis test.
// verts are relative to the box centre; half is the box half extent.
export function triangleIntersectsAabb(half, center, tri) {
  const v0 = sub(tri[0], center);
  const v1 = sub(tri[1], center);
  const v2 = sub(tri[2], center);
  const e0 = sub(v1, v0);
  const e1 = sub(v2, v1);
  const e2 = sub(v0, v2);

  const unit = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const edges = [e0, e1, e2];
  const verts = [v0, v1, v2];
  for (const u of unit) {
    for (const e of edges) {
      const ax = cross(u, e);
      const l = len(ax);
      if (l < 1e-12) continue;
      const n = mul(ax, 1 / l);
      let mn = Infinity, mx = -Infinity;
      for (const v of verts) {
        const p = dot(v, n);
        if (p < mn) mn = p;
        if (p > mx) mx = p;
      }
      const r = half[0] * Math.abs(n[0]) + half[1] * Math.abs(n[1]) + half[2] * Math.abs(n[2]);
      if (mn > r || mx < -r) return false;
    }
  }
  // Face normals of the box.
  for (let i = 0; i < 3; i++) {
    let mn = Infinity, mx = -Infinity;
    for (const v of verts) {
      if (v[i] < mn) mn = v[i];
      if (v[i] > mx) mx = v[i];
    }
    if (mn > half[i] || mx < -half[i]) return false;
  }
  // Triangle plane vs box: the box must straddle the plane.
  const nrm = cross(e0, e1);
  const nl = len(nrm);
  if (nl > 1e-12) {
    const n = mul(nrm, 1 / nl);
    const d = dot(n, v0);
    const vmin = [
      n[0] > 0 ? -half[0] : half[0],
      n[1] > 0 ? -half[1] : half[1],
      n[2] > 0 ? -half[2] : half[2],
    ];
    const vmax = [-vmin[0], -vmin[1], -vmin[2]];
    if (dot(n, vmin) > d) return false;
    if (dot(n, vmax) < d) return false;
  }
  return true;
}
