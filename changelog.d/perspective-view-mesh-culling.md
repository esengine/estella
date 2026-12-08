---
section: Fixed
commits:
  - fix(render): cull meshes against the camera's authored clip planes
---
**Perspective cameras cull meshes at their configured clip distances.** Scene collection preserves those distances even when a wide range rounds the projection's far plane to infinity.
