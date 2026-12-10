---
section: Fixed
commits:
  - fix(render): preserve wet ground simulation in large worlds
---
**Wet ground follows the terrain in large worlds.** Puddles can gather in hollows and drain off raised surfaces far from the world origin, and the simulation carries its history forward as the camera moves.
