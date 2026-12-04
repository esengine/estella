---
section: Fixed
commits:
  - fix(render): apply current cloud shadow strength to fog
---

**Cloud shadow strength takes effect immediately in volumetric fog.** Fog history stores scattering with and without full cloud shadow, and the composite blends the two using the current Cloud Shafts setting.
