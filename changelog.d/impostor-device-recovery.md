---
section: Fixed
commits:
  - fix(render): rebuild lost impostor atlases and reject unusable targets
---
**Distant objects remain visible after the graphics device recovers.** The engine draws the original meshes while it recreates lost impostor pictures. If an atlas cannot be allocated, its cameras stay off the screen and other objects can bake while it waits to retry.
