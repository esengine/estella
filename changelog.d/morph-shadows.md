---
section: Fixed
commits:
  - "fix(render): the shadow of a morphing mesh is the shape's, not the rest pose's"
---
**The shadow of a mesh with blend shapes follows its shape.** A morphing mesh with an ordinary material cast the shadow of its rest shape, wherever the weights had moved it: a draw into a shadow map has no texture of its own, and the shape's was left out with it.
