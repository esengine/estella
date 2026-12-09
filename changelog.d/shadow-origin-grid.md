---
section: Fixed
commits:
  - fix(render): anchor directional shadow texels across origin shifts
---
**Directional shadow edges stay steady when a large scene moves its render origin.** Cascades and the near hair shadow map keep their texels on the same world-space grid as the camera travels.
