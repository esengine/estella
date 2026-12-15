---
section: Fixed
commits:
  - fix(render): preserve nonuniform scale when switching to impostors
---
**Tall and wide objects keep their proportions when switching to distant impostors.** The renderer selects the atlas view in the original mesh's coordinates and applies the object's scale and rotation to the picture. Objects flattened to zero on an axis keep their mesh.
