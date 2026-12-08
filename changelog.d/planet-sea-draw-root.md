---
section: Fixed
commits:
  - fix(terrain): keep planet ground and sea in the same world frame
---
**A grouped planet keeps its authored radius and sea level.** Its ground and sea follow the composed world position, using the same spherical dimensions as terrain queries and collision.
