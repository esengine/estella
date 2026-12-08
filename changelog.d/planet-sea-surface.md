---
section: Fixed
commits:
  - fix(render): identify opaque planetary seas in post-processing
---
**Opaque planetary seas are recognised as water by post-processing.** Planet Sea supplies the same filtered roughness, water marker and shaded normal as other water surfaces, so effects such as Snow Cover treat it as water.
