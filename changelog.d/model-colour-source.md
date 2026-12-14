---
section: Added
commits:
  - feat(modeling): warn when face paint follows the colour map source
---
**Model baking warns when the colour map misses later face paint.** The report identifies the first late paint or stain and the step used for the colour map. Choose a later source with `normalBake.from` or paint directly on the map with a texel stain.
