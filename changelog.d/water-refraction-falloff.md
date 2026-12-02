---
section: Fixed
commits:
  - fix(render): make water refraction falloff portable
---
**Water uses a defined fade at grazing angles.** Refraction and absorption share the same underwater path calculation, and the fallback reuses the original scene-depth sample.
