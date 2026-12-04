---
section: Fixed
commits:
  - fix(render): align baked upper clouds with the world
---
**Baked upper clouds stay anchored to the world as the camera moves.** Both cloud layers share the same camera offset, and the sky shaders and baking paths use the project's kilometre scale when a scene leaves it unset.
