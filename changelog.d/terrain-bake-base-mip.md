---
section: Fixed
commits:
  - fix(terrain): keep fine texture edges sharp in surface bakes
---
**Terrain surface bakes keep fine colour boundaries on software and hardware renderers.** When a baked sample covers at most one source texel, it reads the base mip directly which keeps the transition sharp when the cached page is filtered.
