---
section: Changed
commits:
  - perf(terrain): reduce distance work when grading landscape roads
---
**Applying landscape roads to large terrains takes less time.** Grading compares squared distances when finding the closest spline section and evaluates the full distance only for the winning section or a rounding-sensitive tie.
