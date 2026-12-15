---
section: Fixed
commits:
  - fix(render): filter subpixel atmospheric stars across the camera pixel
---
**Small stars flicker less when the camera turns.** Perspective views of the atmospheric sky now average starlight across each pixel before display encoding. This adds some GPU work where stars are visible.
