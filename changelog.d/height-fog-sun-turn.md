---
section: Fixed
commits:
  - fix(render): refresh height fog shadows after a sun turn
---
**Height fog refreshes its shadows when the sun turns.** Volumetric height fog discards shadow history after smaller changes in the sun's direction so stale fog illumination does not carry into the first frame after a turn.
