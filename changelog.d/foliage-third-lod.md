---
section: Fixed
commits:
  - fix(foliage): select the third mesh in the existing placement set
---
**Trees draw one mesh per part at the transition to their third detail level.** Placed and procedural foliage now share each plant's transforms across all three mesh levels. The selected mesh is also used for its shadows.
