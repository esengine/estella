---
section: Fixed
commits:
  - fix(render): preserve short height fog rays on large planets
---
**Nearby surfaces retain height fog on large planets.** Height fog and volumetric sunlight integrate local ray distances so short segments remain visible even with a planet-scale radius.
