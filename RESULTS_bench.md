# Benchmark results

Environment: Node v22.23.4, Linux x86_64, single thread, no cache between queries.
Dataset: synthetic quadtree city, 1365 tiles, 1024 glb payloads, 4.60 MB total,
120 queries (sphere r=60/120/240 m, 100 m box, 150 m prism footprint).

## Tight bounding volumes (looseness 1.0)

| method | bytes/query | transfer @50 Mbit/s | compute ms (mean/p95) | tiles returned | recall |
|---|---|---|---|---|---|
| S1 tile volumes only | 0 B | 0 s | 0.1 / 0.4 | 12.2 | 1.000 |
| S2 + content AABB | 55.0 KB | 0.01 s | 11.3 / 24.9 | 12.2 | 1.000 |
| S3 + exact triangles | 0.11 MB | 0.02 s | 22.7 / 48.0 | 11.5 | exact |
| download-all baseline | 4.60 MB | 0.74 s | 998 | 11.3 | 0 missed |

On a tight tileset the content bounds coincide with the tile bounds, so S2 buys
nothing in precision. Bytes still drop by 83x.

## Loose bounding volumes (looseness 1.8)

| method | bytes/query | transfer @50 Mbit/s | compute ms (mean/p95) | tiles returned | recall |
|---|---|---|---|---|---|
| S1 tile volumes only | 0 B | 0 s | 0.1 / 0.5 | 17.9 | 1.000 |
| S2 + content AABB | 80.3 KB | 0.01 s | 18.7 / 41.0 | 15.2 | 1.000 |
| S3 + exact triangles | 0.149 MB | 0.02 s | 29.8 / 63.7 | 11.5 | exact |
| download-all baseline | 4.60 MB | 0.74 s | 1014 | 11.3 | 0 missed |

## Very loose bounding volumes (looseness 3.0)

| method | bytes/query | transfer @50 Mbit/s | compute ms (mean/p95) | tiles returned | recall |
|---|---|---|---|---|---|
| S1 tile volumes only | 0 B | 0 s | 0.2 / 0.7 | 29.0 | 1.000 |
| S2 + content AABB | 130.5 KB | 0.02 s | 33.8 / 67.8 | 15.2 | 1.000 |
| S3 + exact triangles | 0.20 MB | 0.03 s | 40.4 / 77.5 | 11.5 | exact |
| download-all baseline | 4.60 MB | 0.74 s | 1058 | 11.3 | 0 missed |

## What the numbers say

- Recall is 1.000 at every stage and every looseness: the conservative contract
  holds, and no stage ever loses a tile the exact query would return.
- Byte cost of a cold query falls from 4.60 MB to 80 KB (57x) at the loose setting,
  and to 55 KB (83x) on the tight one. At 50 Mbit/s that is 0.74 s versus 0.01 s.
- S1 is free but degrades as tiling gets looser: 12.2 → 17.9 → 29.0 candidate
  tiles. S2 flattens that curve at 15.2, which is the practical argument for
  harvesting accessor bounds from the header.
- Compute time is dominated by file-open overhead in this harness (12-16 header
  reads), not by intersection arithmetic.

## Reproduce

```bash
node bench/make_city.js ./data/city_tight  5 1.0
node bench/make_city.js ./data/city_loose  5 1.8
node bench/make_city.js ./data/city_vloose 5 3.0
NQ=120 NBASE=10 node bench/bench.js ./data/city_tight
NQ=120 NBASE=10 node bench/bench.js ./data/city_loose
NQ=120 NBASE=10 node bench/bench.js ./data/city_vloose
python3 bench/plot.py
```
