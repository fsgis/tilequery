# Quickstart

## 1. Point it at a tileset directory

```
mycity/
  tileset.json
  tiles/....glb
```

`tileset.json` may use `box`, `region`, or `sphere` bounding volumes, and tiles may
carry a `transform`. Nested transforms are composed on load.

## 2. Build the tree once

```js
const tileset = buildTileset(json);      // { root, tileCount }
```

`buildTileset` does not read any content. It only materialises the tile tree,
converting every bounding volume to an oriented box in ECEF so the same
intersection code handles all three volume types.

## 3. Pick a stage

- `stage: 1` — instant preview, no network. Returns a superset.
- `stage: 2` — reads the glTF JSON chunk of surviving tiles (~4 KB each). Still a
  superset, much tighter on loose tilesets.
- `stage: 3` — decodes triangles for surviving tiles and returns the exact set.

A common UI pattern: run stage 1 on every camera move, stage 2 when the user
starts dragging a selection, stage 3 when they release it.

## 4. Read the stats

```js
const { hits, stats } = await runQuery(root, q, { provider, stage: 2 });
// stats.bytesRead, stats.tilesVisited, stats.tilesPruned, stats.hits
```

`bytesRead` is measured by the provider, so it reflects what a real ranged HTTP
request would cost.

## 5. Write your own provider

```js
class HttpProvider {
  async read(uri, start = 0, end = null) {
    const res = await fetch(uri, { headers: { Range: `bytes=${start}-${end ?? ''}` } });
    return Buffer.from(await res.arrayBuffer());
  }
}
```

`runQuery` awaits every provider call, so an async provider works as is.
