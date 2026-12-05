---
section: Fixed
commits:
  - fix(foliage): apply weather wind without overwriting material strength
---
**Weather wind preserves the strength authored in foliage materials.** The built-in Foliage shader shares the weather multiplier used by sprites, including on individually placed meshes, and responds to edits to its base strength during a storm.
