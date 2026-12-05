---
section: Fixed
commits:
  - fix(render): composite local light fog after the sky
---
**Local light fog now attenuates the sky in either effect order.** A sky listed later in a post-process volume is composited before the fog, so a low sun respects the fog's extinction.
