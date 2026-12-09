---
section: Fixed
commits:
  - fix(render): keep dynamic GI interpolation on the same surface
---
**Half-resolution Dynamic GI follows surface boundaries.** It uses the full-resolution lighting lookup where interpolation would mix different surfaces, reducing bright and dark halos at depth edges.
