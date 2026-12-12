---
section: Fixed
commits:
  - fix(foliage): draw one plant detail level at each distance and ground conifer cards
---
**A field of trees no longer draws both the tree and its distant card at the same time.** In perspective, adjacent meshes switch at the same distance from each plant’s root. Orthographic cameras select one level as you zoom. A conifer’s triangular cards now reach the ground when the detailed trunk disappears.
