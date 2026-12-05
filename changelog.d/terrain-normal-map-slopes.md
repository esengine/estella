---
section: Fixed
commits:
  - fix(terrain): preserve authored slopes in layer normal maps
---
**Terrain normal maps retain their authored relief.** Ground and planet shaders use the full tangent-space normal to light the surface, and the layer's normal strength scales its slope consistently.
