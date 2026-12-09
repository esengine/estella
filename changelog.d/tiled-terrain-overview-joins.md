---
section: Fixed
commits:
  - fix(terrain): stitch streamed pages to their coarse neighbors
---
**Streamed terrain stays closed where detailed tiles meet the overview.** Shared vertices read the same page on both sides of the join while distant terrain can keep its lower-resolution height data.
