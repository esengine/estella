---
section: Added
commits:
  - "feat(nav): a FlowField plans one way to the goals for a whole crowd, built in slices and repaired where a cell changes"
---
**`FlowField` plans once for a whole crowd.** Over a `NavGrid`, every cell holds the cost of reaching the nearest goal and the neighbour to step to, so a thousand walkers making for one place read a cell each instead of planning a path each. `update(maxMs)` builds it over several frames, nearest the goals first. A cell whose walkability changes is repaired where it stands: a wall that falls re-plans only the cells that gain by it. A `breach` price lets the cheapest way lead through a blocked cell, for walkers that break walls. On a 256 x 256 grid at a phone's CPU speed the longest single step went from about 60 ms (the whole field again) to the budget given.
