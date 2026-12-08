---
section: Fixed
commits:
  - fix(render): preserve HDR light shaft colour
---
**Strong light shafts keep their tint.** The shafts pass preserves the ratio of the colour channels when its result exceeds the HDR buffer range, avoiding a washed-out glow after tone mapping.
