---
section: Fixed
commits:
  - fix(render): apply Model tint alpha to cutout shadows
---
**Cutout Model materials respect tint alpha in their shadows.** Leaves and other cutout meshes stop casting a shadow where material tint lowers their coverage below the alpha cutoff.
