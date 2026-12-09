---
section: Fixed
commits:
  - fix(render): preserve scene depth with local-light volumetric fog
---
**Local-light volumetric fog keeps logarithmic depth available in wide perspective views.** The final fog pass reads the visible surface depth, keeping both attenuation and scattered light correct at different distances.
