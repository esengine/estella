---
section: Fixed
commits:
  - fix(render): reject cross-silhouette history in TAA and TSR
---
**Newly revealed sky keeps its colour through TAA and TSR.** Temporal history is clipped against current pixels with similar geometry coverage, so shaded geometry from the previous frame is less likely to leave a dark trail against the sky.
