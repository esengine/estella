---
section: Fixed
commits:
  - fix(render): filter wet highlights across the perspective pixel
---
**Smooth wet ground and rivulets produce steadier highlights as the camera moves.** The rain shader accounts for changing view angles within each perspective pixel, so a narrow reflection is less likely to appear as a white spark on one pixel and vanish on the next.
