---
section: Fixed
commits:
  - fix(render): bind opaque depth for screen colour materials
---
**Depth-aware screen effects distinguish near and distant surfaces.** Materials that read both the screen colour and the opaque scene depth now receive both inputs, including after layered refraction.
