---
section: Fixed
commits:
  - fix(render): retain the smallest perspective depth differences
---
**Post-processing preserves the smallest depth differences near distant clip planes.** Perspective unprojection keeps those depth differences from rounding away before reflections, fog and other effects can use them.
