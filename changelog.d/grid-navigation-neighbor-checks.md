---
section: Changed
commits:
  - perf(navigation): reuse grid clearance checks for diagonal moves
---
**Groups of agents can replan faster on navigation grids.** The search reuses the clearance checks for the two cells on either side of a diagonal step, preserving routes and the rules that keep agents from cutting corners.
