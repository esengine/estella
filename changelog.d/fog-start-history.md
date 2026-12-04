---
section: Fixed
commits:
  - fix(render): discard fog history from before its start distance
---
**Distant fog appears as foreground objects move away.** Height Fog recomputes volumetric light where the previous frame's ray ended in front of the fog.
