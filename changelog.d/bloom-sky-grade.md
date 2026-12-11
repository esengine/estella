---
section: Fixed
commits:
  - fix(render): preserve sky coverage through bloom
---
**Bloom keeps sky and surface coverage separate for later colour effects.** Highlight compression and exposure can distinguish the bright sky from the terrain at an antialiased edge, even when bloom adds no visible glow.
