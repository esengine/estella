---
section: Fixed
commits:
  - fix(render): preserve grazing planetary shadows in height fog
---
**Haze keeps its sunlit and shadowed regions at sunrise and sunset.** Height fog calculates the edge of a large planet's shadow without rounding away the small angle of the sunlight.
