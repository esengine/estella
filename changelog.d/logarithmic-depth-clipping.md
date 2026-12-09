---
section: Fixed
commits:
  - fix(render): clip out-of-range fragments before writing logarithmic depth
---
**Distant ocean geometry no longer draws a stray line across the horizon.** Logarithmic depth draws respect the authored near and far planes before writing color, depth, or surface data, even when the projection has lost precision at the ends of a wide range.
