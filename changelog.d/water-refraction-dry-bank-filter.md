---
section: Fixed
commits:
  - fix(render): filter dry bank pixels out of water refraction
---
**Water refraction keeps dry banks from bleeding into the water.** Colour filtering checks neighbouring depths and blends the samples that lie on the far side of the water surface.
