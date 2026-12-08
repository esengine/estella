---
section: Fixed
commits:
  - fix(render): honor translucent shaft occluders without MSAA
---
**Translucent surfaces attenuate light shafts with MSAA off.** In a scene with a sky underlay, the shafts pass reads the original scene coverage so glass and other partially opaque surfaces let only their uncovered share of the light through.
