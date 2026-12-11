---
section: Fixed
commits:
  - fix(foliage): align placed plant contacts with rebased rendering
---
**Placed plants respond where they are drawn in large worlds.** Nearby plant queries and contact bending preserve the local offsets of parented foliage and contact entities when render-origin rebasing is enabled.
