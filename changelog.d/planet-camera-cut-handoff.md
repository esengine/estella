---
section: Fixed
commits:
  - fix(planet): draw detail for the new view after camera jumps
---
**Planet terrain updates its level of detail after long camera jumps.** When a complete cut for the new view is available, the terrain uses it while the finest pages load. Small camera moves can still keep the previous detail during streaming. Fine and coarse patches align their shared edges to close gaps during the transition.
