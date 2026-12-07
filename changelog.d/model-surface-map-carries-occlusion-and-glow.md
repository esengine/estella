---
section: Changed
commits:
  - "perf(modeling): a baked model's surface map carries its occlusion and its glow"
  - "perf(modeling): a model's material reads the occlusion and the glow its surface map carries"
---
**A baked model has three maps where it had five.** A model with a surface map (`normalBake.surface`) keeps its occlusion in that map's red and the share of its paint that glows in its alpha, and its material reads both from there: `u_occlusionMap` names the surface map, and the paint is the emissive map, masked by the Model shader's new `u_emissiveMask`. The glow used to be a map of its own the size of the paint, three channels and nearly all black, and the occlusion a fourth file: a scene of fourteen such models held 155 MB less video memory at 1080p after the change, and drew the same picture. A model without a surface map still gets the two maps of their own. A model baked before this still reads its old maps; bake it again (the editor's model tools, or `bake-model`) to get the three, and delete its `_emissive.png` and `_occlusion.png` if `bake-model` made them, which leaves old products where it finds them. A project that bakes models on the device must bake them again, since the device no longer makes a glow map for an old material to read.
