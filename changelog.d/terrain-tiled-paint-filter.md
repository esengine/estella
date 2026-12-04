---
section: Fixed
commits:
  - fix(terrain): share paint filtering across tiled and untiled ground
---
**Painted material transitions stay smooth on tiled terrain.** Detailed tiles, their distant overviews and ordinary heightfields use the same filtering for both weight maps, so gradients keep their intermediate weights.
