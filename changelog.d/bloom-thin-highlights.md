---
section: Fixed
commits:
  - fix(render): preserve thin highlights in bloom
---
**Bloom preserves highlights as narrow as one pixel.** The effect applies its soft threshold before downsampling, so a small bright light can keep its glow beside darker pixels.
