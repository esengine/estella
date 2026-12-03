---
section: Changed
commits:
  - perf(assets): stream PNG data without a Blob
---
**Terrain PNGs start decoding with less overhead.** The decoder sends the compressed bytes straight to the streaming inflater and preserves the exact samples used by heightmaps, paint maps and terrain layers.
