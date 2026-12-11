---
section: Fixed
commits:
  - fix(terrain): match overview sampling at clipped terrain edges
---
**Tiled terrain reads overview paint and normals at the correct positions when the map edge cuts through an LOD page.** The material blend uses the same clipped sample intervals as the geometry. The surface cache fades into live shading at clipped map boundaries to keep narrow edge detail visible.
