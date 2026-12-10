---
section: Fixed
commits:
  - fix(render): align 2D indirect lighting after rebasing
---
**2D indirect light stays aligned with emitters and walls far from the world origin.** Parented emitters, emissive sprites, and walls retain their local offsets in the indirect lighting pass.
