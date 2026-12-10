---
section: Fixed
commits:
  - fix(render): preserve oblique planetary fog at the horizon
---
**Fog stays consistent around a large planet’s horizon.** Height fog and volumetric fog retain the precision of oblique distances to the planet centre, so distant terrain keeps its intended visibility when viewed away from the principal axes.
