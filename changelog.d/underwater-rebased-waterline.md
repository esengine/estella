---
section: Fixed
commits:
  - fix(water): keep the waterline smooth after world origin rebasing
---
**The edge of the underwater effect stays smooth far from the world origin.** The lens and water surface are compared in the same render-relative coordinates, so a partially submerged view keeps its gradual blend.
