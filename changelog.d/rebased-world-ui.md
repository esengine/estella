---
section: Fixed
commits:
  - fix(render): align world-space UI after rebasing
---
**World-space UI stays aligned with its parent objects at large coordinates.** Visuals retain small local offsets, keeping the drawn content aligned with its clipping bounds and stencil masks.
