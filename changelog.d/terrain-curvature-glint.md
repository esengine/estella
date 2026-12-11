---
section: Fixed
commits:
  - fix(render): filter highlights across terrain slopes
---
**Glossy hillside highlights stay steadier as the camera moves.** Both area terrain shaders account for how much the ground normal turns within a pixel, including in orthographic views.
