---
section: Fixed
commits:
  - fix(water): preserve texture gradients through water flow
---
**Water surface textures keep the correct filtering as they flow.** The visible surface and the optical bake use explicit texture gradients for advected normals. The water also measures those gradients in local space, avoiding blocky surface detail far from world zero.
