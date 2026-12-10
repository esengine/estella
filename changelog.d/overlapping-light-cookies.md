---
section: Fixed
commits:
  - fix(render): keep light cookies with their own lights
---
**Lights at the same position keep their own projection textures.** The renderer assigns a cookie to the light’s accepted draw slot, so a second light at the same position cannot overwrite it, even when the light limit drops that second light.
