---
section: Changed
commits:
  - perf(render): collect wholly visible mesh placements in bulk
---
**Fully visible mesh placement groups need less CPU time to collect.** The renderer copies cached instance records in one pass when the view contains the whole group and no placement needs a separate distance or level-of-detail decision.
