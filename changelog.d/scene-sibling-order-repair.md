---
section: Changed
commits:
  - perf(scene): repair authored sibling order in one projection pass
---
**Large scenes with reordered siblings load faster.** The editor and runtime restore saved sibling order by updating the affected rows in place, preserving other entities’ positions and the order of unlisted siblings.
