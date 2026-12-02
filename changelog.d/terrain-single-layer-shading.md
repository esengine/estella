---
section: Changed
commits:
  - perf(terrain): skip blend math for singly painted ground
---
**Ground painted with a single layer takes less GPU work to shade.** Terrain and Planet keep the same texture detail on that layer while avoiding the calculations used to blend multiple layers.
