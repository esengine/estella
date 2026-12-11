---
section: Added
commits:
  - "feat(foliage): Far Mesh - a field of mesh plants draws a cheaper mesh of the plant in its far versions, where most of its plants and most of its triangles are"
---
**A Foliage of mesh plants can draw a cheaper mesh far off.** Its Far Mesh is drawn for the plant in the field's far
versions, where most of its plants stand; the plant itself is drawn near the eye. The far mesh is drawn with the field's
material, so it must map the same picture as the plant: a tree's `detail` 1 beside its `detail` 2 does.
