# tilequery API

All functions are exported from `src/index.js` (package entry `tilequery`).
The library is dependency-free and uses ES modules.

## Query primitives (`src/query.js`)

Every query object answers one question for a tile bounding volume:
"could anything inside this volume satisfy the query?" The answer is
conservative (may over-approximate, never omits).

### `SphereQuery`

```js
new SphereQuery(centerEcef, radiusMetres)
SphereQuery.fromGeodetic(lonDeg, latDeg, heightM, radiusMetres)
```

`testObb(obb) -> boolean`, `testTriangle(p0, p1, p2) -> boolean`.

### `ObbQuery`

`ObbQuery` carries an oriented box (centre, orthonormal axes, half extents).

```js
new ObbQuery(obb)
ObbQuery.fromGeodeticBox(lonMin, latMin, lonMax, latMax, hMin, hMax)
```

### `PrismQuery`

Vertical prism over a lon/lat polygon between two ellipsoidal heights.

```js
new PrismQuery([[lon, lat], ...], hMin, hMax)
```

The prism footprint is reduced to its ENU axis-aligned bounds, so it
over-covers for strongly oblique footprints.

## Tileset (`src/tileset.js`)

```js
buildTileset(tilesetJson) -> { root, tileCount }
walk(node, fn)
runQuery(root, query, { provider, stage }) -> { hits, stats }
runBaselineFullDownload(root, query, { provider }) -> { hits, stats }
```

`stage` is 1, 2 or 3 (see README). `hits` is a list of `{ uri, level, geometricError }`.
`stats` contains `tilesVisited`, `tilesPruned`, `candidates`, `headersRead`,
`bytesRead`, `contentsDecoded`, `trianglesTested`, `hits`.

## Providers (`src/provider.js`)

```js
new LocalProvider(rootDir)     // Node file system
new MemoryProvider(Map<uri, Buffer>)
```

Interface: `read(uri, start?, end?)` returning a `Buffer` or `Uint8Array`,
and optionally `size(uri)`. Both count `bytesRead` and `reads`; call `reset()`
between queries. `runQuery` awaits every `read` call, so an asynchronous
provider (for example HTTP `Range` requests) is a drop-in replacement.

## Content parsing (`src/gltf.js`)

```js
parseContentHeader(buf) -> { json, binOffset, glbOffset, rtcCenter, headerBytes }
contentAabb(buf, offsetFix) -> { min, max }
contentTriangles(buf, offsetFix) -> { positions, indices }
```

Supports glTF-Binary (glb) and Batched 3D Model (b3dm, including `RTC_CENTER`).
Throws `NeedsMoreBytes` when the supplied buffer is too short for the header,
which lets a caller grow a ranged read.

## Bounds (`src/bounds.js`)

AABB, OBB helpers: `obbFromTilesetBox`, `aabbFromTilesetRegion`,
`obbIntersectsSphere`, `obbIntersectsObb` (separating-axis, 15 axes),
`triangleIntersectsAabb` (separating-axis, 13 axes).

## Math (`src/math.js`)

`geodeticToEcef`, `ecefToGeodetic`, `enuBasis`, `mat4Multiply`,
`mat4FromTRS`, `mat4TransformPoint`, and vector helpers.
