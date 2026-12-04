---
section: Fixed
commits:
  - fix(render): keep ambient occlusion on the correct surface
---
**Thin objects keep their own ambient occlusion.** SSAO and GTAO use the same depth sample throughout the reduced passes and evaluate a full-resolution pixel directly when none of its nearby gathers match its surface.
