---
section: Fixed
commits:
  - fix(render): keep mesh instances intact during depth-prepass captures
---
**The frame debugger preserves mesh placement when depth prepass is enabled.** Capturing a frame keeps the same per-draw instance data in the depth and color passes on devices that support multi-draw.
