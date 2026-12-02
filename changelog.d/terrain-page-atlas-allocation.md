---
section: Fixed
commits:
  - fix(terrain): allocate page atlases without staging blank pixels
---
**Layered terrain page atlases allocate directly on startup.** This removes the blank pixel upload and avoids a shared-heap allocation failure on native when creating the default paired paint atlas. Terrain pages still fill their atlas regions as they become visible.
