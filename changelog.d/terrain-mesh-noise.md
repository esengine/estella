---
section: Fixed
commits:
  - fix(terrain): preserve procedural ground colour on distant meshes
---
**Terrain materials keep their procedural colour variation on distant meshes.** The broad colour patches and irregular layer transitions retain their detail when the camera rebases a large world.
