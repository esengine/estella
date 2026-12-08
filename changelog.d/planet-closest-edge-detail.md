---
section: Fixed
commits:
  - fix(render): measure planet detail distance along spherical edges
---
**Fine detail stays visible on neighbouring planet faces.** The terrain selects detail using the closest point along a patch's spherical edge, avoiding a premature switch to a coarser patch near face seams.
