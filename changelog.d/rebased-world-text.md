---
section: Fixed
commits:
  - fix(render): rebase retained world text before drawing
---
**World-space text stays visible and aligned at large coordinates.** Glyphs keep their local offsets when the camera shifts the render origin, so labels line up with their parents and clipping masks.
