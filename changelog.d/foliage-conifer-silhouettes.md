---
section: Fixed
commits:
  - fix(foliage): preserve tiered conifer silhouettes and distinct far cards
---
**Distant pines keep their trunk and layered crown as the camera pulls back.** Foliage and generated worlds now simplify tiered conifers painted with a vertical colour strip when the resulting mesh needs at most half the original triangles. Other trees keep their crossed cards. Decorations that share a mesh and material can now use different card shapes and texture regions in the same chunk.
