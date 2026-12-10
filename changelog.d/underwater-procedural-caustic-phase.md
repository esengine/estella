---
section: Fixed
commits:
  - fix(water): preserve procedural caustics in large worlds
---
**Procedural caustics keep their detail far from the world origin.** The water surface and underwater view keep their caustic pattern in world space when the renderer rebases, including when the baked field is disabled.
