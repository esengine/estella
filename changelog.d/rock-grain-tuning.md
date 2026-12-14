---
section: Changed
commits:
  - "feat(modeling): a rock's grain is tuned from its source - material.detail with a strength and a bump alone keeps the grain the rock is given, so a rebake no longer undoes a stronger relief"
---
**A rock's grain can be made stronger or fainter in its model.** `material: { detail: { strength, bump } }` with no texture and no size now keeps the grain a rock is given and sets how much it varies the colour (0..1) and tilts the light (0..2). Before, the only way to change them was to edit the baked `.esmaterial`, which the next bake overwrote. A model with no rock that gives `detail` without a texture is told why that does not work.
