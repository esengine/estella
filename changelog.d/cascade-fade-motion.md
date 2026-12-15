---
section: Fixed
commits:
  - fix(render): stabilize cascade fades during sub-texel camera movement
---
**Directional shadows fade more smoothly as the camera moves.** The transition between shadow cascades and the fade to open light now follow small camera movements while shadow sampling stays aligned to the texel grid.
