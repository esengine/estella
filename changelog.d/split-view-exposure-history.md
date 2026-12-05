---
section: Fixed
commits:
  - fix(render): keep exposure history per camera
---
**Split-screen cameras now adapt their exposure independently.** A camera keeps its history when another camera renders at a different resolution, so bright and dark views can share the screen without clipping or abrupt brightness changes.
