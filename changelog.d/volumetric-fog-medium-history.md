---
section: Fixed
commits:
  - fix(render): refresh volumetric fog when its medium changes
---
**Volumetric fog responds on the first frame when its density or range changes.** Each camera drops the scattering history computed for the previous fog layer when the resolved medium changes.
