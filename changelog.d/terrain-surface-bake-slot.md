---
section: Fixed
commits:
  - fix(terrain): keep surface atlas slots reserved for pending bakes
---
**Terrain surface pages keep their atlas slots while shaders compile.** Moving the camera during a long compile no longer queues another write over a slot still waiting for its first bake.
