---
section: Fixed
commits:
  - fix(terrain): keep area maps aligned after world origin rebasing
---
**Colour and occlusion maps keep their coverage on rebased terrain.** Finite ground retains its edges and authored maps when drawn far from the world origin, whether its surface is shaded live or baked.
