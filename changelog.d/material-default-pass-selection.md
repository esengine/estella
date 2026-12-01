---
section: Fixed
commits:
  - fix(render): use material defaults before the first draw
---
**Material defaults apply during the first render pass.** Coverage, transmission, tip passes, and shadow density now read shader defaults as soon as the renderer selects a pass. The same defaults and world-unit conversion apply when the GPU uniform block is eventually created.
