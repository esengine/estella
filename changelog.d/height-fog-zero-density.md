---
section: Changed
commits:
  - perf(render): skip height fog passes at zero density
---
**Height Fog stops drawing when its density reaches zero.** Fading fog out now skips both the full-resolution fog composite and the volumetric lighting pass. Any positive density restores the applicable passes, including in planetary scenes.
