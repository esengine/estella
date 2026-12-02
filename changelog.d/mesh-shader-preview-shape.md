---
section: Fixed
commits:
  - fix(render): preserve mesh shape while material shaders compile
---
**Terrain and cutout meshes wait for their own shaders during asynchronous compilation.** The generic preview no longer draws flat terrain tiles, solid leaf cards or other placeholder shapes for materials that deform vertices or use alpha coverage.
