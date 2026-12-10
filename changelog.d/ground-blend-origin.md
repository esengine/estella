---
section: Fixed
commits:
  - fix(render): anchor ground blend seams and textures in world space
---
**Ground Blend seams and tiled overlays stay in place when the render origin moves.** The seam uses the same deterministic noise on different rendering backends. Existing materials keep their authored fade distance, noise scale and texture settings, with a new noise pattern.
