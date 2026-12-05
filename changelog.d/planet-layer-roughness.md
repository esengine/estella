---
section: Fixed
commits:
  - fix(render): preserve single-layer texture arrays and planet roughness
---
**Terrain with a single layer uses its authored textures, and planet layers use their own roughness.** A smooth layer can now reflect sunlight more sharply than a rough layer on the same planet.
