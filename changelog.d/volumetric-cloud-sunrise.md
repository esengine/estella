---
section: Fixed
commits:
  - fix(render): apply current sunrise fade to fog cloud shadows
---

**Volumetric fog follows the sun at the horizon.** Fog compositing applies the current local cloud-shadow fade. Rays entering cloud shadow at sunrise are recalculated when their history has no cloud transmission.
