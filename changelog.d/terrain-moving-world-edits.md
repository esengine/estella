---
section: Fixed
commits:
  - fix(terrain): refresh world edits when a resident terrain moves
---
**Moving a terrain keeps world-space ground edits at their original location.** Pages that leave a flattened or raised area recover their original shape, and the area is reapplied to the pages that move under it.
