---
section: Fixed
commits:
  - fix(render): honor the volumetric share of bright fog lighting
---
**Height Fog preserves its Volumetric Light blend under bright sunlight.** The glow and marched lighting now contribute in the proportions set by the effect, preventing a strong sun from adding excess haze at intermediate settings.
