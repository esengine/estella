---
section: Fixed
commits:
  - fix(terrain): preserve detail when baked terrain pages are magnified
---
**Terrain virtual textures preserve surface detail when the camera moves closer.** Terrain Layers now blends into live shading where a baked page has too few texels for the screen. Set `u_surfaceSharp` to 0 to keep using eligible baked pages at any magnification.
