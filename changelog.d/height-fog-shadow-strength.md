---
section: Fixed
commits:
  - fix(render): honor sun shadow strength in volumetric fog
---
**Height Fog respects the sun's Shadow Strength.** Partially shaded fog retains the corresponding share of direct sunlight, and a strength change takes effect on the first frame.
