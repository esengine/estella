---
section: Fixed
commits:
  - fix(render): preserve camera depth through screen effects
---
**Screen effects preserve camera composition and distant occlusion.** Cameras draw with depth, share a screen-sized composition surface, and apply the display transform after the screen stack.
