---
section: Fixed
commits:
  - fix(render): trace reflections using the water surface record
---
**Screen-space reflections follow distant ocean waves and keep the water material's roughness when the ground is wet.** The ocean records the normal used for lighting, and the wet-ground reflection effect only modifies land surfaces.
