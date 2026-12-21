"""Figure for the SoftwareX draft: byte cost and candidate-tile ablation."""

import json
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

plt.rcParams.update({
    "font.family": "DejaVu Sans",
    "font.size": 9,
    "axes.linewidth": 0.8,
    "figure.dpi": 300,
})

tags = [("city_tight", "tight BV\n(looseness 1.0)"),
        ("city_loose", "loose BV\n(1.8)"),
        ("city_vloose", "very loose BV\n(3.0)")]
data = {}
for tag, _ in tags:
    with open(f"data/bench_{tag}.json") as fh:
        data[tag] = json.load(fh)

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.2, 3.0))

# --- Panel A: bytes per query, log scale, loose tileset as the representative case
d = data["city_loose"]
labels = ["S2 + content AABB", "S3 + exact triangles", "download-all\nbaseline"]
vals = [d["stage2"]["bytesMean"], d["stage3"]["bytesMean"], d["baseline"]["bytesPerQuery"]]
colors = ["#6ea8c8", "#2b6c8f", "#b04a3f"]
ypos = np.arange(len(labels))[::-1]
ax1.barh(ypos, vals, color=colors, height=0.62, edgecolor="white")
ax1.set_xscale("log")
ax1.set_yticks(ypos)
ax1.set_yticklabels(labels, fontsize=7.5)
ax1.set_xlabel("bytes read per cold query (log scale; S1 reads 0 B)", fontsize=8)
ax1.set_xlim(2e4, 1.4e7)
ax1.axvline(d["datasetBytes"], color="#b04a3f", ls=":", lw=1)
for y, v, real in zip(ypos, vals, vals):
    txt = f"{real/1e3:.0f} KB" if real < 1e6 else f"{real/1e6:.1f} MB"
    ax1.text(v * 1.12, y, txt, va="center", fontsize=7)
ax1.set_title("(a) network cost of one query", fontsize=8.5, loc="left")

# --- Panel B: candidate tiles vs bounding-volume looseness
loos = [1.0, 1.8, 3.0]
s1 = [data[t]["stage1"]["hitsMean"] for t, _ in tags]
s2 = [data[t]["stage2"]["hitsMean"] for t, _ in tags]
tr = [data[t]["stage3"]["hitsMean"] for t, _ in tags]
ax2.plot(loos, s1, "o-", color="#c05a4a", label="S1: tile BV only", lw=1.4, ms=4)
ax2.plot(loos, s2, "s-", color="#2b6c8f", label="S2: + content AABB", lw=1.4, ms=4)
ax2.plot(loos, tr, "--", color="#4a4a4a", label="exact answer", lw=1.2)
ax2.set_xlabel("bounding-volume looseness", fontsize=8)
ax2.set_ylabel("tiles returned per query", fontsize=8)
ax2.set_xticks(loos)
ax2.set_ylim(0, 34)
ax2.legend(fontsize=7, frameon=False, loc="upper left")
ax2.set_title("(b) precision vs tiling looseness", fontsize=8.5, loc="left")
for ax in (ax1, ax2):
    ax.tick_params(labelsize=7.5)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)

fig.tight_layout(pad=0.6)
fig.savefig("figures/FIG_tilequery.png", bbox_inches="tight")
print("wrote figures/FIG_tilequery.png")
