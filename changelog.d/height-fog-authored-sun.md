---
section: Fixed
commits:
  - fix(render): preserve manually aimed height fog under the clock
---
**Height fog keeps its manually set glow direction when Follow Scene Sun is off.** Time of Day still tints the fog, and a scene keeps the same directional haze whether or not the clock is moving the scene lights.
