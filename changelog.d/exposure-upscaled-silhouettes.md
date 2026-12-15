---
section: Fixed
commits:
  - fix(render): apply exposure to opaque surfaces before sky upscaling
---
**Distant silhouettes no longer pick up a bright rim when auto or local exposure darkens a scene rendered at reduced resolution.** The renderer now applies the same exposure to the image and its stored foreground before blending sky and geometry at screen resolution.
