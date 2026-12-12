---
section: Fixed
commits:
  - fix(render): preserve sky coverage through FXAA
---
**FXAA preserves shaded silhouettes through the final tone map.** FXAA samples the combined image and the geometry contribution with identical weights when a later effect needs the sky and geometry separately.
