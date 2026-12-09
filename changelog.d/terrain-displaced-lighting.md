---
section: Fixed
commits:
  - fix(terrain): shade the slopes created by material displacement
---
**Displaced terrain receives light on its actual slopes.** Terrain Layers includes the slope of its height displacement in lighting and screen-space normals, whether surface detail is sampled live or baked into terrain pages.
