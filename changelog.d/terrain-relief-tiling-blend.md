---
section: Fixed
commits:
  - fix(terrain): blend relief with each tiling projection
---
**Terrain relief blends smoothly between repeating and randomized tiles.** Small changes to anti-tiling strength keep ridges and grooves from jumping at the midpoint of the blend.
