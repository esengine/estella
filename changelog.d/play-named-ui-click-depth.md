---
section: Fixed
commits:
  - fix(ui): expose the framebuffer-to-pointer conversion
  - fix(play): click named UI at its drawn depth
---
**Named UI clicks in play preview follow the rendered position of perspective controls.** The action uses the game's pointer hit test and canvas scaling, and reports when the target is clipped or passes the pointer through.
