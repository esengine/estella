---
section: Fixed
commits:
  - fix(render): keep depth of field focused at long distances
---
**Depth of field can autofocus on distant objects.** The focus history now represents distances beyond the half-float colour limit, keeping the selected plane sharp while other depths still blur.
