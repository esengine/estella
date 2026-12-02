---
section: Changed
commits:
  - perf(render): skip scene input scans for unused shader inputs
---
**The renderer skips draw-list scans for unused scene inputs.** Registered shader layouts tell the renderer when the scene color, screen color or scene picture cannot be requested.
