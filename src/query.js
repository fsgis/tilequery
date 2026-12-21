// Query primitives. Every primitive answers one question for a tile bounding
// volume: "could anything inside this volume satisfy the query?"
// The answer is conservative (no false negatives) by construction.

import {
  geodeticToEcef, ecefToEnuDelta, enuBasis, sub, dot, len, add, mul,
} from './math.js';
import {
  obbIntersectsSphere, obbIntersectsObb, obbCorners, aabbFromPoints,
  triangleIntersectsAabb,
} from './bounds.js';

export class SphereQuery {
  constructor(center, radius) {
    this.kind = 'sphere';
    this.center = center;
    this.radius = radius;
  }
  static fromGeodetic(lon, lat, h, radius) {
    return new SphereQuery(geodeticToEcef(lon, lat, h), radius);
  }
  testObb(o) {
    return obbIntersectsSphere(o, this.center, this.radius);
  }
  // Exact test against a triangle.
  testTriangle(p0, p1, p2) {
    const r2 = this.radius * this.radius;
    const c = this.center;
    const a = sub(p0, c), b = sub(p1, c), d = sub(p2, c);
    const q = closestPtPointTriangle([0, 0, 0], a, b, d);
    return dot(q, q) <= r2;
  }
  describe() {
    return { kind: 'sphere', radius: this.radius };
  }
}

// Separating-axis test between a convex polygon and a triangle, both in 2D.
function convexVsTriangle2D(poly, tri) {
  const axes = [];
  const pushNormals = (ring) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      axes.push([-(b[1] - a[1]), b[0] - a[0]]);
    }
  };
  pushNormals(poly);
  pushNormals(tri);
  for (const [ax, ay] of axes) {
    const l = Math.hypot(ax, ay);
    if (l < 1e-12) continue;
    const nx = ax / l, ny = ay / l;
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (const p of poly) {
      const v = p[0] * nx + p[1] * ny;
      if (v < aMin) aMin = v;
      if (v > aMax) aMax = v;
    }
    for (const p of tri) {
      const v = p[0] * nx + p[1] * ny;
      if (v < bMin) bMin = v;
      if (v > bMax) bMax = v;
    }
    if (aMax < bMin || bMax < aMin) return false;
  }
  return true;
}

// Closest point on a triangle to p (Ericson, Real-Time Collision Detection).
function closestPtPointTriangle(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return add(a, mul(ab, v));
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return add(a, mul(ac, w));
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return add(b, mul(sub(c, b), w));
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den, w = vc * den;
  return add(a, add(mul(ab, v), mul(ac, w)));
}

export class ObbQuery {
  constructor(obb) {
    this.kind = 'obb';
    this.obb = obb;
  }
  // Axis-aligned box given lon/lat bounds and a height range, as an ECEF OBB.
  static fromGeodeticBox(lonMin, latMin, lonMax, latMax, hMin, hMax) {
    const hMid = (hMin + hMax) / 2;
    const lonMid = (lonMin + lonMax) / 2;
    const latMid = (latMin + latMax) / 2;
    const basis = enuBasis(lonMid, latMid);
    const origin = geodeticToEcef(lonMid, latMid, hMid);
    const dx = (lonMax - lonMin) * 111320 * Math.cos((latMid * Math.PI) / 180);
    const dy = (latMax - latMin) * 110540;
    const dz = hMax - hMin;
    return new ObbQuery({
      center: origin,
      axes: [basis.east, basis.north, basis.up],
      half: [dx / 2, dy / 2, dz / 2],
    });
  }
  testObb(o) {
    return obbIntersectsObb(this.obb, o);
  }
  testTriangle(p0, p1, p2) {
    // Express the triangle in the query box frame, then run the box-triangle SAT.
    const toLocal = (p) => {
      const d = sub(p, this.obb.center);
      return [dot(d, this.obb.axes[0]), dot(d, this.obb.axes[1]), dot(d, this.obb.axes[2])];
    };
    return triangleIntersectsAabb(this.obb.half, [0, 0, 0], [toLocal(p0), toLocal(p1), toLocal(p2)]);
  }
  describe() {
    return { kind: 'obb', half: this.obb.half };
  }
}

// Vertical prism: a lon/lat footprint extruded between two heights.
// Tiles are tested in a local ENU frame at the footprint centroid; the test is
// conservative (footprint is reduced to its ENU axis-aligned bounds).
export class PrismQuery {
  constructor(polygon, hMin, hMax) {
    this.kind = 'prism';
    this.polygon = polygon;
    this.hMin = hMin;
    this.hMax = hMax;
    let sx = 0, sy = 0;
    for (const [lon, lat] of polygon) { sx += lon; sy += lat; }
    this.lon0 = sx / polygon.length;
    this.lat0 = sy / polygon.length;
    this.origin = geodeticToEcef(this.lon0, this.lat0, (hMin + hMax) / 2);
    this.basis = enuBasis(this.lon0, this.lat0);
    const pts = polygon.map(([lon, lat]) =>
      ecefToEnuDelta(geodeticToEcef(lon, lat, (hMin + hMax) / 2), this.origin, this.basis));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    this.bounds = {
      minX: Math.min(...xs), maxX: Math.max(...xs),
      minY: Math.min(...ys), maxY: Math.max(...ys),
      minZ: hMin - (hMin + hMax) / 2, maxZ: hMax - (hMin + hMax) / 2,
    };
    this.polyEnu = pts.map((p) => [p[0], p[1]]);
  }
  testObb(o) {
    const corners = obbCorners(o);
    const enu = corners.map((c) => ecefToEnuDelta(c, this.origin, this.basis));
    const b = aabbFromPoints(enu);
    const q = this.bounds;
    return !(
      b.max[0] < q.minX || b.min[0] > q.maxX ||
      b.max[1] < q.minY || b.min[1] > q.maxY ||
      b.max[2] < q.minZ || b.min[2] > q.maxZ
    );
  }
  testTriangle(p0, p1, p2) {
    const tri = [p0, p1, p2].map((p) => ecefToEnuDelta(p, this.origin, this.basis));
    const zmin = Math.min(tri[0][2], tri[1][2], tri[2][2]);
    const zmax = Math.max(tri[0][2], tri[1][2], tri[2][2]);
    if (zmax < this.bounds.minZ || zmin > this.bounds.maxZ) return false;
    return convexVsTriangle2D(this.polyEnu, tri.map((t) => [t[0], t[1]]));
  }
  describe() {
    return { kind: 'prism', hMin: this.hMin, hMax: this.hMax, vertices: this.polygon.length };
  }
}
