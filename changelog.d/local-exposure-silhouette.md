---
section: Fixed
commits:
  - fix(render): preserve thin silhouettes in local exposure
---
**Local exposure preserves detail on thin silhouettes against a bright sky.** When the reduced-resolution exposure guide contains little detail from a thin object, the effect uses that pixel's own brightness to keep its exposure stable.
