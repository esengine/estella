---
section: Fixed
commits:
  - fix(render): keep cloud shadow edges stable during camera movement
---
**Cloud shadows fade smoothly at the edge of their reach.** The fade follows the camera as the shadow map updates, so distant terrain keeps a continuous transition from shade to sunlight.
