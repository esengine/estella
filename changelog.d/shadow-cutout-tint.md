---
section: Fixed
commits:
  - fix(render): respect cutout tint alpha in mesh shadows
---
**Cutout shadows respect material tint opacity.** Toon, Matcap, Hair and Sprite Unlit meshes stop casting shadows where tint opacity cuts away the visible surface.
