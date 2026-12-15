---
section: Fixed
commits:
  - fix(render): keep uniform sprite opacity across fogged MSAA edges
---
**Flat translucent sprites keep their full width beside fogged surfaces of the same colour on WebGL2.** At common opacities such as 50%, fog now checks whether the sprite continues across neighbouring pixels before borrowing a depth from the surface.
