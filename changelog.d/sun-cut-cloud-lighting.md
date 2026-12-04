---
section: Fixed
commits:
  - fix(render): refresh cloud and fog lighting after sun cuts
---
**Clouds and volumetric fog update their lighting when the sun direction jumps.** Clouds and fog discard stale lighting from previous frames, and baked clouds render live while the panorama refreshes.
