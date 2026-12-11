---
section: Fixed
commits:
  - fix(water): align filtered textures with the baked grid
---
**Water shading follows the baked shoreline more closely.** The water surface, wave effects and caustics now sample the same grid positions as water depth and height, reducing visible offsets near the edges of low-resolution water zones.
